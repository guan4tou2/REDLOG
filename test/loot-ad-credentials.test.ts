import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { LootDetector } from '../src/core/loot-detector'
import { DETECT_AS_LOOT, compileShape } from '../src/core/secret-patterns'

// #176. Active Directory and SSH credential material in captured output,
// recorded as loot and masked like every other loot value: NetNTLMv2
// responses, Kerberoast and AS-REP hashes, SAM/NTDS account lines, whole
// OpenSSH private keys and PuTTY keys, beside the JWT rule that was already
// there.
//
// Every value here is synthetic: hex and base64 drawn from a hash of a label,
// laid out as the tool prints it. And, as in secret-patterns-golden.test.ts,
// every credential-shaped string is assembled from fragments at runtime, so a
// scanner reading this file sees no credential in it.

const cat = (...parts: string[]): string => parts.join('')
/** `n` hex characters, the same for the same label on every run. */
function hex(label: string, n: number): string {
  let out = ''
  for (let i = 0; out.length < n; i++) out += crypto.createHash('sha256').update(`${label}#${i}`).digest('hex')
  return out.slice(0, n)
}
function b64(label: string, n: number): string {
  let out = ''
  for (let i = 0; out.length < n; i++) out += crypto.createHash('sha512').update(`${label}#${i}`).digest('base64').replace(/=+$/, '')
  return out.slice(0, n)
}
const LM_EMPTY = cat('aad3b435b51404ee', 'aad3b435b51404ee')
const TGS = cat('$krb5', 'tgs$')
const ASREP = cat('$krb5', 'asrep$')
const OSSH_BEGIN = cat('-----BEGIN OPENSSH PRIV', 'ATE KEY-----')
const OSSH_END = cat('-----END OPENSSH PRIV', 'ATE KEY-----')
const PPK = (v: 2 | 3): string => cat('PuTTY-User-Key', `-File-${v}: `)
// The same first line every unencrypted ed25519 OpenSSH key begins with: the
// format's magic, cipher `none`, kdf `none`, one key.
const OSSH_FIRST = cat('b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW')
const openssh = (label: string, eol = '\n'): string =>
  [OSSH_BEGIN, OSSH_FIRST, b64(`${label}-1`, 70), b64(`${label}-2`, 70), b64(`${label}-3`, 44) + '==', OSSH_END].join(eol)

const ntlmv2 = (user: string, domain: string, label: string): string =>
  cat(user, '::', domain, ':', hex(`${label}-chal`, 16), ':', hex(`${label}-proof`, 32), ':', '0101000000000000', hex(`${label}-blob`, 240))
const tgs23 = (label: string): string =>
  cat(TGS, '23$*svc_sql$CORP.LOCAL$MSSQLSvc/sql01.corp.local:1433*$', hex(`${label}-ck`, 32), '$', hex(`${label}-ed`, 512))
const tgs18 = (label: string): string =>
  cat(TGS, '18$svc_web$CORP.LOCAL$*http/web01.corp.local*$', hex(`${label}-ck`, 24), '$', hex(`${label}-ed`, 480))
const asrep23 = (label: string): string => cat(ASREP, '23$bob@CORP.LOCAL:', hex(`${label}-ck`, 32), '$', hex(`${label}-ed`, 400))
const asrep18 = (label: string): string => cat(ASREP, '18$carol$CORP.LOCAL$', hex(`${label}-ck`, 24), '$', hex(`${label}-ed`, 384))
const ntds = (user: string, rid: number, label: string): string => cat(user, ':', String(rid), ':', LM_EMPTY, ':', hex(label, 32), ':::')
const jwt = (label: string): string => [
  Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'),
  Buffer.from(JSON.stringify({ sub: label, iat: 1700000000 })).toString('base64url'),
  b64(`${label}-sig`, 43).replace(/\+/g, '-').replace(/\//g, '_')
].join('.')
const ppk = (v: 2 | 3, label: string): string => [
  `${PPK(v)}ssh-ed25519`, 'Encryption: none', `Comment: ${label}`, 'Public-Lines: 2', b64(`${label}-pub1`, 64), b64(`${label}-pub2`, 20),
  ...(v === 3 ? ['Key-Derivation: Argon2id'] : []),
  'Private-Lines: 1', b64(`${label}-priv`, 44), `Private-MAC: ${hex(`${label}-mac`, 64)}`
].join('\n')
const ppkPrivate = (label: string): string => b64(`${label}-priv`, 44)

interface Fixture { name: string; text: string; value: string }
/** What the NTLMv2 rule records: from the `::` after the user. */
const fromPair = (line: string): string => line.slice(line.indexOf('::'))
/** What the SAM/NTDS rule records: from the `:` before the rid. */
const fromRid = (line: string): string => line.slice(line.search(/:\d+:[0-9a-f]{32}:/))

/** What each rule must find, with the value it must record. */
const POSITIVE: Record<string, Fixture[]> = {
  ntlmv2_response: [
    { name: 'Responder', text: `[SMB] NTLMv2-SSP Hash     : ${ntlmv2('alice', 'CORP', 'r1')}`, value: fromPair(ntlmv2('alice', 'CORP', 'r1')) },
    { name: 'a machine account from ntlmrelayx', text: `[*] ${ntlmv2('WS01$', 'CORP', 'r2')}`, value: fromPair(ntlmv2('WS01$', 'CORP', 'r2')) },
    { name: 'a hashcat input line', text: ntlmv2('bob', 'corp.local', 'r3'), value: fromPair(ntlmv2('bob', 'corp.local', 'r3')) },
    { name: 'an empty domain', text: `hash: ${ntlmv2('eve', '', 'r4')}`, value: fromPair(ntlmv2('eve', '', 'r4')) }
  ],
  kerberoast: [
    { name: 'GetUserSPNs, etype 23', text: `$krb5... written to hashes.txt\n${tgs23('k1')}`, value: tgs23('k1') },
    { name: 'GetUserSPNs, etype 18', text: tgs18('k2'), value: tgs18('k2') },
    { name: 'Rubeus', text: `[*] Hash                   : ${tgs23('k3')}`, value: tgs23('k3') }
  ],
  asrep_roast: [
    { name: 'GetNPUsers, etype 23', text: asrep23('a1'), value: asrep23('a1') },
    { name: 'etype 18', text: `  ${asrep18('a2')}`, value: asrep18('a2') },
    { name: 'Rubeus', text: `[*] Hash                   : ${asrep23('a3')}`, value: asrep23('a3') }
  ],
  ntds_hash: [
    { name: 'secretsdump SAM', text: `[*] Dumping local SAM hashes (uid:rid:lmhash:nthash)\n${ntds('Administrator', 500, 'n1')}`, value: fromRid(ntds('Administrator', 500, 'n1')) },
    { name: 'secretsdump NTDS, a domain user', text: ntds('CORP.LOCAL\\alice', 1104, 'n2'), value: fromRid(ntds('CORP.LOCAL\\alice', 1104, 'n2')) },
    { name: 'krbtgt', text: ntds('krbtgt', 502, 'n3'), value: fromRid(ntds('krbtgt', 502, 'n3')) },
    { name: 'a machine account with its status', text: `${ntds('DC01$', 1000, 'n4')} (status=Enabled)`, value: fromRid(ntds('DC01$', 1000, 'n4')) },
    { name: 'nxc --sam, after its columns', text: `SMB  10.0.0.5  445  DC01  ${ntds('Guest', 501, 'n5')}`, value: fromRid(ntds('Guest', 501, 'n5')) }
  ],
  ssh_private_key: [
    { name: 'cat id_ed25519', text: `$ cat ~/.ssh/id_ed25519\n${openssh('s1')}\n$ `, value: openssh('s1') },
    { name: 'CRLF line ends', text: openssh('s2', '\r\n'), value: openssh('s2', '\r\n') }
  ],
  putty_private_key: [
    { name: 'version 3', text: ppk(3, 'p1'), value: ppk(3, 'p1').slice(0, ppk(3, 'p1').indexOf(ppkPrivate('p1')) + 44) },
    { name: 'version 2', text: `type key.ppk\n${ppk(2, 'p2')}`, value: ppk(2, 'p2').slice(0, ppk(2, 'p2').indexOf(ppkPrivate('p2')) + 44) }
  ],
  // The JWT rule is older than #176; these hold it to the same standard.
  jwt: [
    { name: 'a bearer header', text: `Authorization: Bearer ${jwt('j1')}`, value: jwt('j1') },
    { name: 'a cookie', text: `Set-Cookie: session=${jwt('j2')}; HttpOnly`, value: jwt('j2') }
  ]
}

/** Near-misses: text that looks like the rule and is not what it records. */
const NEGATIVE: Record<string, Fixture[]> = {
  ntlmv2_response: [
    { name: 'NTLMv1 (24-byte fields)', text: cat('alice::CORP:', hex('v1a', 48), ':', hex('v1b', 48), ':', hex('v1c', 16)), value: '' },
    { name: 'a 15-hex challenge', text: cat('alice::CORP:', hex('c', 15), ':', hex('p', 32), ':', hex('b', 200)), value: '' },
    { name: 'a proof that is not hex', text: cat('alice::CORP:', hex('c', 16), ':', 'z'.repeat(32), ':', hex('b', 200)), value: '' },
    { name: 'a blob too short to be one', text: cat('alice::CORP:', hex('c', 16), ':', hex('p', 32), ':', hex('b', 20)), value: '' },
    { name: 'one colon after the user', text: cat('alice:CORP:', hex('c', 16), ':', hex('p', 32), ':', hex('b', 200)), value: '' },
    { name: 'no user before the `::`', text: cat('::CORP:', hex('c', 16), ':', hex('p', 32), ':', hex('b', 200)), value: '' }
  ],
  kerberoast: [
    { name: 'hashcat --help', text: cat('  13100 | Kerberos 5, etype 23, TGS-REP | ', TGS, '23$'), value: '' },
    { name: 'an unknown etype', text: cat(TGS, '99$*svc$CORP$spn*$', hex('x', 32), '$', hex('y', 200)), value: '' },
    { name: 'a checksum that is not hex', text: cat(TGS, '23$*svc$CORP$spn*$', 'g'.repeat(32), '$', hex('y', 200)), value: '' },
    { name: 'an encrypted part too short', text: cat(TGS, '23$*svc$CORP$spn*$', hex('x', 32), '$', hex('y', 40)), value: '' },
    { name: 'no principal fields', text: cat(TGS, '23$', hex('x', 32), '$', hex('y', 200)), value: '' }
  ],
  asrep_roast: [
    { name: 'hashcat --help', text: cat('  18200 | Kerberos 5, etype 23, AS-REP | ', ASREP, '23$'), value: '' },
    { name: 'a 20-hex checksum', text: cat(ASREP, '23$bob@CORP.LOCAL:', hex('x', 20), '$', hex('y', 200)), value: '' },
    { name: 'no separator before the encrypted part', text: cat(ASREP, '23$bob@CORP.LOCAL:', hex('x', 32), hex('y', 200)), value: '' },
    { name: 'a TGS hash is not an AS-REP hash', text: tgs23('cross'), value: '' }
  ],
  ntds_hash: [
    { name: 'no trailing colons', text: cat('Administrator:500:', LM_EMPTY, ':', hex('a', 32)), value: '' },
    { name: 'a rid that is not a number', text: cat('Administrator:x:', LM_EMPTY, ':', hex('a', 32), ':::'), value: '' },
    { name: 'an /etc/passwd line', text: 'root:x:0:0:root:/root:/bin/bash', value: '' },
    { name: 'a 31-hex NT hash', text: cat('alice:1104:', LM_EMPTY, ':', hex('a', 31), ':::'), value: '' },
    { name: 'a bare LM:NT pair, which is the NTLM rule\'s', text: cat(LM_EMPTY, ':', hex('a', 32)), value: '' },
    { name: 'no user before the rid', text: cat(':500:', LM_EMPTY, ':', hex('a', 32), ':::'), value: '' }
  ],
  ssh_private_key: [
    { name: 'a public key', text: cat('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI', b64('pub', 43), ' op@kali'), value: '' },
    { name: 'a header with no footer (head -3)', text: [OSSH_BEGIN, OSSH_FIRST, b64('h', 70)].join('\n'), value: '' },
    { name: 'the header alone, as a man page names it', text: `the file begins ${OSSH_BEGIN} and ends ${OSSH_END}`, value: '' },
    { name: 'an RSA PEM key, which is the private-key rule\'s', text: [cat('-----BEGIN RSA PRIV', 'ATE KEY-----'), b64('rsa', 64), cat('-----END RSA PRIV', 'ATE KEY-----')].join('\n'), value: '' }
  ],
  putty_private_key: [
    { name: 'a header with no private lines', text: [`${PPK(3)}ssh-ed25519`, 'Encryption: none', 'Public-Lines: 1', b64('x', 64)].join('\n'), value: '' },
    { name: 'an SSH2 public key file', text: ['---- BEGIN SSH2 PUBLIC KEY ----', b64('y', 64), '---- END SSH2 PUBLIC KEY ----'].join('\n'), value: '' },
    { name: 'version 1, which does not exist', text: ppk(3, 'v1').replace('-File-3:', '-File-1:'), value: '' }
  ],
  jwt: [
    { name: 'a JWT header alone', text: `header ${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}`, value: '' },
    { name: 'two segments', text: jwt('two').split('.').slice(0, 2).join('.'), value: '' },
    { name: 'a payload that is not JSON', text: [jwt('p').split('.')[0], 'abcdefghijkl', 'mnopqrstuvwx'].join('.'), value: '' }
  ]
}

const of = (text: string, type: string): string[] =>
  new LootDetector().findMatches(text).filter((m) => m.type === type).map((m) => m.value)

describe('AD and SSH credential material is loot (#176)', () => {
  for (const [type, fixtures] of Object.entries(POSITIVE)) {
    describe(type, () => {
      for (const f of fixtures) {
        it(`finds ${f.name}`, () => {
          // A value is recorded to its first 500 characters, as every loot
          // value is (loot-detector.ts, delivery/loot-values.ts MAX_VALUE).
          expect(of(f.text, type)).toEqual([f.value.slice(0, 500)])
        })
      }
      for (const f of NEGATIVE[type]) {
        it(`does not take ${f.name}`, () => {
          expect(of(f.text, type)).toEqual([])
        })
      }
    })
  }

  it('records the rules after every older one, so an older text keeps its matches and their order', () => {
    const added = ['ntlmv2_response', 'kerberoast', 'asrep_roast', 'ntds_hash', 'ssh_private_key', 'putty_private_key']
    expect(DETECT_AS_LOOT.slice(-added.length).map((r) => r.type)).toEqual(added)
  })

  it('keeps two OpenSSH keys apart, though they begin with the same line', () => {
    const values = of(`${openssh('two-a')}\n${openssh('two-b')}`, 'ssh_private_key')
    expect(values).toEqual([openssh('two-a').slice(0, 500), openssh('two-b').slice(0, 500)])
    expect(values[0]).not.toBe(values[1])
    // What the older header rule records for the same two keys is one value.
    const headers = of(`${openssh('two-a')}\n${openssh('two-b')}`, 'private_key')
    expect(new Set(headers).size).toBe(1)
  })

  it('finds a SAM line and also its LM:NT pair, as a shadow line is also a crypt hash', () => {
    const line = ntds('Administrator', 500, 'both')
    const types = new LootDetector().findMatches(line).map((m) => m.type)
    expect(types).toEqual(['ntlm_hash', 'ntds_hash'])
  })

  it('finds every account in a whole secretsdump', () => {
    const users = Array.from({ length: 50 }, (_, i) => ntds(`CORP\\user${i}`, 1100 + i, `dump-${i}`))
    const out = ['[*] Using the DRSUAPI method to get NTDS.DIT secrets', ...users, '[*] Kerberos keys grabbed'].join('\n')
    expect(of(out, 'ntds_hash')).toEqual(users.map(fromRid))
  })
})

// ─── Cost on the ingest path ────────────────────────────────────────────────

/** A large output with nothing in it to find, shaped like what a scan prints. */
function largeOutput(bytes: number): string {
  const lines: string[] = []
  let size = 0
  for (let i = 0; size < bytes; i++) {
    const line = i % 7 === 0
      ? `Nmap scan report for host-${i}.corp.local (10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255})`
      : i % 7 === 1 ? `445/tcp  open  microsoft-ds  Windows Server 2019 Standard 17763 microsoft-ds (workgroup: CORP)`
        : i % 7 === 2 ? `SMB  10.0.${i & 255}.5  445  DC01  [+] CORP\\svc_${i}:Summer2024 (Pwn3d!)`
          : i % 7 === 3 ? `ldap://dc01.corp.local:389 cn=user${i},ou=Users,dc=corp,dc=local memberOf: Domain Users`
            : i % 7 === 4 ? `${hex(`noise-${i}`, 40)}  ${i}  ${hex(`n2-${i}`, 16)}::$`
              : `drwxr-xr-x  2 root root 4096 Jan  1 00:00 share-${i} :: ${'a'.repeat(i % 50)}`
    lines.push(line)
    size += line.length + 1
  }
  return lines.join('\n')
}

/** What `findMatches` cost before #176: the built-in rules that existed then. */
const compiled = (rules: typeof DETECT_AS_LOOT): Array<{ re: RegExp; group: number }> => rules.map(({ shape, group }) => ({ re: compileShape(shape), group }))
const BEFORE = compiled(DETECT_AS_LOOT.slice(0, DETECT_AS_LOOT.length - 6))
const NOW = compiled(DETECT_AS_LOOT)
/** The rule loop of `findMatches`, without what is the same either way. */
function scanWith(rules: Array<{ re: RegExp; group: number }>, text: string): number {
  let n = 0
  for (const { re, group } of rules) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) { if (m[0].length === 0) re.lastIndex++; else if (m[group]) n++ }
  }
  return n
}
function best(times: number, fn: () => void): number {
  let t = Infinity
  for (let i = 0; i < times; i++) { const t0 = performance.now(); fn(); t = Math.min(t, performance.now() - t0) }
  return t
}

describe('the new rules on a large output', () => {
  const text = largeOutput(8 * 1024 * 1024)
  // With every kind of credential once, at the end: the scan reaches them.
  const withLoot = `${text}\n${ntlmv2('alice', 'CORP', 'big')}\n${tgs23('big')}\n${asrep23('big')}\n${ntds('Administrator', 500, 'big')}\n${openssh('big')}\n${ppk(3, 'big')}`

  it('finds nothing new in 8 MiB with nothing to find, and each one when it is there', () => {
    const detector = new LootDetector()
    const added = new Set(['ntlmv2_response', 'kerberoast', 'asrep_roast', 'ntds_hash', 'ssh_private_key', 'putty_private_key'])
    expect(detector.findMatches(text).filter((m) => added.has(m.type))).toEqual([])
    expect(new Set(detector.findMatches(withLoot).filter((m) => added.has(m.type)).map((m) => m.type))).toEqual(added)
  }, 60_000)

  // A measurement, so on request (REDLOG_PERF=1), as secret-patterns-linear's
  // ratio is: timings on a shared runner are not a gate. It prints what the
  // added rules cost beside the rules that were there, on the same text.
  it.runIf(process.env.REDLOG_PERF === '1')('costs the ingest path little beside the rules before it', () => {
    const detector = new LootDetector()
    const before = best(5, () => { scanWith(BEFORE, text) })
    const after = best(5, () => { scanWith(NOW, text) })
    const whole = best(5, () => { detector.findMatches(text) })
    // eslint-disable-next-line no-console
    console.log(`[loot #176] 8 MiB without loot: the rules before ${before.toFixed(0)} ms, with the six added ${after.toFixed(0)} ms (+${(after - before).toFixed(0)} ms); findMatches whole ${whole.toFixed(0)} ms`)
    // A tenth of what the rules cost before, at most.
    expect(after - before).toBeLessThan(before * 0.1 + 5)
  }, 300_000)
})

// ─── Recorded, linked and masked ────────────────────────────────────────────

let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let ingestMod: typeof import('../src/core/ingest')
let ops: typeof import('../src/core/db/operators')
const sqlite = requires('better-sqlite3')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ingestMod = await import('../src/core/ingest')
  ops = await import('../src/core/db/operators')
}
const { deliveryRedactionPolicy, redactForDelivery } = await import('../src/core/delivery/redact')

sqlite.describe('through ingest', () => {
  let dir: string
  let opId: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-loot-176-'))
    db.initDB(dir)
    opId = ops.ensurePrimaryOperator('op-primary', 'Primary', ops.generateToken()).id
    const d = new LootDetector()
    d.configure({ identity: { projectId: 'proj', engagementId: 'eng', operatorId: opId } })
    ingestMod.configureIngest({ lootDetector: d })
  })
  afterEach(() => {
    ingestMod._resetIngest()
    try { db.closeDB() } catch { /* */ }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const cases: Array<[string, string, string]> = [
    ['ntlmv2_response', 'responder -I eth0', `[SMB] NTLMv2-SSP Hash     : ${ntlmv2('alice', 'CORP', 'i1')}`],
    ['kerberoast', 'GetUserSPNs.py -request corp.local/alice', tgs23('i2')],
    ['asrep_roast', 'GetNPUsers.py corp.local/ -usersfile users.txt', asrep23('i3')],
    ['ntds_hash', 'secretsdump.py corp.local/admin@dc01', ntds('CORP\\bob', 1105, 'i4')],
    ['ssh_private_key', 'cat id_ed25519', openssh('i5')],
    ['putty_private_key', 'type key.ppk', ppk(3, 'i6')]
  ]
  for (const [type, command, stdout] of cases) {
    it(`${type}: one loot row, linked to the command it came from`, () => {
      const source = ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_end', command, stdout, exit_code: 0 }, operatorId: opId, engagementId: 'eng' }).event!
      const rows = events.queryEvents({ limit: 50 }).filter((e) => e.agentType === 'loot')
      expect(rows).toHaveLength(1)
      const loot = rows[0].data as { matches: Array<{ type: string }>; _causes?: string[]; source?: string }
      expect(loot.matches.map((m) => m.type)).toContain(type)
      expect(loot._causes).toEqual([source.id])
      expect(loot.source).toBe(command)
    })

    it(`${type}: masked whole wherever loot is masked on the way out`, () => {
      // Delivery runs every DETECT_AS_LOOT shape over each text it hands out
      // (src/core/delivery/redact.ts) and masks the whole match, so a new rule
      // is masked there with no change to that code.
      const value = new LootDetector().findMatches(stdout).find((m) => m.type === type)!.value
      const out = redactForDelivery({ agentType: 'shell', data: { subtype: 'command_end', command, stdout } }, deliveryRedactionPolicy({ denylist: [], lootValues: [value] }))
      const masked = (out.data as { stdout: string }).stdout
      expect(masked).toContain('[REDACTED:')
      // Not one 16-character piece of the value is left in what goes out.
      const pieces = (value.match(/[A-Za-z0-9+/=]{16}/g) ?? [])
      expect({ type, left: pieces.filter((p) => masked.includes(p)) }).toEqual({ type, left: [] })
    })
  }

  it('in what the record itself shows, a new value is masked as the LM:NT pair is: not by the ingest spans', () => {
    // The ingest spans mask a token (`[A-Za-z0-9_./+=-]{16,}`) that contains a
    // loot value, so a value that spans a `:`, `$`, `*`, `\\` or a newline is
    // not one token and gets no span. That is true of `ntlm_hash`,
    // `shadow_entry` and `database_url` already, and of every rule here. Pinned
    // so a change to it is a decision about all of them (#176 report).
    const spansOf = (command: string, stdout: string): number => {
      const e = ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_end', command, stdout, exit_code: 0 }, operatorId: opId, engagementId: 'eng' }).event!
      return ((e.data.redactions as Array<{ field: string; pattern: string }> | undefined) ?? []).filter((r) => r.field === 'stdout' && r.pattern === 'denylist').length
    }
    expect(spansOf('cat pair.txt', cat(LM_EMPTY, ':', hex('pair', 32)))).toBe(0)
    expect(spansOf('cat sam.txt', ntds('Administrator', 500, 'parity'))).toBe(0)
  })
})
