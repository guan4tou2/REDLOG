// Spec 071 T041: the source credential registry (FR-072–076, plan D7).
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cred-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

const creds = await import('../src/core/credentials')
const { _replaceIcaclsForTests } = await import('../src/core/fs-acl')
const { installIcaclsRecorder } = await import('./helpers/icacls')
const DIR = path.join(FAKE_HOME, '.redlog', 'credentials')
const REGISTRY = path.join(DIR, 'registry.json')
const posix = process.platform !== 'win32'

const bearerOf = (producer: string): string => fs.readFileSync(creds.credentialFilePath(producer), 'utf8').trim()
const mode = (p: string): number => fs.statSync(p).mode & 0o777

describe('source credentials', () => {
  beforeEach(() => { fs.rmSync(DIR, { recursive: true, force: true }) })
  afterAll(() => { fs.rmSync(FAKE_HOME, { recursive: true, force: true }) })

  it('issues a one-line credential file and keeps only digests in the registry', () => {
    const issued = creds.issueCredential({ producer: 'shell', now: 1000 })
    expect(issued).toMatchObject({ producer: 'shell', class: 'shell', generation: 1, kinds: null, project: null })
    const file = creds.credentialFilePath('shell')
    expect(file).toBe(path.join(DIR, 'shell.cred'))
    const text = fs.readFileSync(file, 'utf8')
    expect(text).toMatch(/^rlc1\.[A-Za-z0-9_-]{22}\.1\.[A-Za-z0-9_-]{43}\n$/)
    const secret = text.trim().split('.')[3]
    const registry = fs.readFileSync(REGISTRY, 'utf8')
    expect(registry).not.toContain(secret)
    const entry = JSON.parse(registry).credentials[0]
    expect(entry.generations[0].secret_sha256).toBe(crypto.createHash('sha256').update(secret).digest('hex'))
    expect(entry.generations[0].mac_key).toBe(creds.deriveMacKey(secret).toString('hex'))
    if (posix) {
      expect(mode(DIR)).toBe(0o700)
      expect(mode(file)).toBe(0o600)
      expect(mode(REGISTRY)).toBe(0o600)
    }
    expect(fs.readdirSync(DIR).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('derives the MAC key as HMAC-SHA256(secret, "redlog-handoff-mac/1")', () => {
    const fake = 'not-a-real-secret-fixture-value-0000000000'
    const expected = crypto.createHmac('sha256', fake).update('redlog-handoff-mac/1').digest('hex')
    expect(creds.deriveMacKey(fake).toString('hex')).toBe(expected)
  })

  it('verifies a bearer and refuses every altered one with the same reason', () => {
    creds.issueCredential({ producer: 'builtin-terminal' })
    const bearer = bearerOf('builtin-terminal')
    const ok = creds.verifyBearer(bearer)
    expect(ok.ok && ok.credential.class).toBe('builtin-terminal')
    const [p, id, gen, secret] = bearer.split('.')
    const flipped = secret.slice(0, -1) + (secret.endsWith('A') ? 'B' : 'A')
    expect(creds.verifyBearer([p, id, gen, flipped].join('.'))).toEqual({ ok: false, reason: 'invalid' })
    expect(creds.verifyBearer([p, id, '2', secret].join('.'))).toEqual({ ok: false, reason: 'invalid' })
    expect(creds.verifyBearer([p, 'A'.repeat(22), gen, secret].join('.'))).toEqual({ ok: false, reason: 'invalid' })
    expect(creds.verifyBearer(`${bearer} `)).toEqual({ ok: false, reason: 'malformed' })
    expect(creds.verifyBearer(`${bearer}\n`)).toEqual({ ok: false, reason: 'malformed' })
    expect(creds.verifyBearer('a'.repeat(64))).toEqual({ ok: false, reason: 'malformed' })
    expect(creds.verifyBearer('')).toEqual({ ok: false, reason: 'malformed' })
    expect(creds.verifyBearer(`${bearer}x`.repeat(3))).toEqual({ ok: false, reason: 'malformed' })
  })

  it('refuses a second issue for a source that holds a live credential', () => {
    creds.issueCredential({ producer: 'http-proxy' })
    expect(() => creds.issueCredential({ producer: 'http-proxy' })).toThrow(/rotate/)
  })

  it('binds kinds only to plugins and a project only to remote hosts', () => {
    expect(() => creds.issueCredential({ producer: 'plugin:c2' })).toThrow(/kinds/)
    expect(() => creds.issueCredential({ producer: 'remote:jump1' })).toThrow(/project/)
    expect(() => creds.issueCredential({ producer: 'shell', kinds: ['shell:command_start'] })).toThrow()
    expect(() => creds.issueCredential({ producer: 'shell', project: 'p' })).toThrow()
    for (const bad of ['plugin:', 'plugin:../x', 'remote:A', 'operator', 'shell:x', 'plugin:c2:x', 'Shell', 'remote:shell', 'plugin:http-proxy', 'plugin:remote-x']) {
      expect(() => creds.issueCredential({ producer: bad, kinds: ['k:x'], project: 'p' }), bad).toThrow(/not a source name/)
    }
    const plugin = creds.issueCredential({ producer: 'plugin:c2', kinds: ['scanner:c2_checkin', 'scanner:c2_checkin'] })
    expect(plugin.kinds).toEqual(['scanner:c2_checkin'])
    expect(creds.credentialFilePath('plugin:c2')).toBe(path.join(DIR, 'plugin.c2.cred'))
    const remote = creds.issueCredential({ producer: 'remote:jump1', project: 'eng-1' })
    expect(remote.project).toBe('eng-1')
    const v = creds.verifyBearer(bearerOf('remote:jump1'))
    expect(v.ok && v.credential).toMatchObject({ class: 'remote', project: 'eng-1' })
  })

  it('rotation: the previous generation has a 10-minute bearer grace, and only it', () => {
    creds.issueCredential({ producer: 'shell', now: 0 })
    const gen1 = bearerOf('shell')
    const t = 1_000_000
    expect(creds.rotateCredential('shell', t).generation).toBe(2)
    const gen2 = bearerOf('shell')
    expect(gen2).not.toBe(gen1)
    expect(gen2.split('.')[1]).toBe(gen1.split('.')[1])
    expect(creds.verifyBearer(gen2, t).ok).toBe(true)
    expect(creds.verifyBearer(gen1, t + creds.ROTATION_GRACE_MS - 1).ok).toBe(true)
    expect(creds.verifyBearer(gen1, t + creds.ROTATION_GRACE_MS)).toEqual({ ok: false, reason: 'retired' })
    // A second rotation inside the grace does not extend gen 1's.
    creds.rotateCredential('shell', t + 1000)
    expect(creds.verifyBearer(gen1, t + 2000)).toEqual({ ok: false, reason: 'retired' })
    expect(creds.verifyBearer(gen2, t + 2000).ok).toBe(true)
  })

  it('handoff MAC keys: a retired generation counts for files observed before its retirement, for 7 days', () => {
    const { id } = creds.issueCredential({ producer: 'pcap-agent', now: 0 })
    const secret1 = bearerOf('pcap-agent').split('.')[3]
    creds.rotateCredential('pcap-agent', 5000)
    const week = creds.HANDOFF_MAC_WINDOW_MS
    expect(week).toBe(7 * 24 * 3600 * 1000)
    expect(creds.handoffMacKey(id, 1, 4999, 5000)?.equals(creds.deriveMacKey(secret1))).toBe(true)
    expect(creds.handoffMacKey(id, 1, 5000, 5000)).toBeNull()
    // Owner 2026-12-25: a retired generation's key expires 7 days after the
    // rotation, not with the 10-minute bearer grace.
    expect(creds.handoffMacKey(id, 1, 4999, 5000 + creds.ROTATION_GRACE_MS)).not.toBeNull()
    expect(creds.handoffMacKey(id, 1, 4999, 5000 + week - 1)).not.toBeNull()
    expect(creds.handoffMacKey(id, 1, 4999, 5000 + week)).toBeNull()
    // The current generation does not expire, and is not good before its issue.
    expect(creds.handoffMacKey(id, 2, 999_999, 5000 + 30 * week)).not.toBeNull()
    expect(creds.handoffMacKey(id, 2, 4999, 5000)).toBeNull()
    expect(creds.handoffMacKey(id, 2, 5000, 5000)).not.toBeNull()
    expect(creds.handoffMacKey(id, 3, 0)).toBeNull()
    // A clock set back before the rotation does not revive gen 1, and a file
    // cannot be observed after the receiver's now.
    expect(creds.handoffMacKey(id, 1, 4999, 4999)).toBeNull()
    expect(creds.handoffMacKey(id, 2, 6000, 5500)).toBeNull()
    // A retired generation with no retirement time counts for nothing.
    const file = path.join(FAKE_HOME, '.redlog', 'credentials', 'registry.json')
    const saved = fs.readFileSync(file, 'utf8')
    const reg = JSON.parse(saved) as { credentials: Array<{ id: string; generations: Array<{ gen: number; retired_at?: number }> }> }
    delete reg.credentials.find((e) => e.id === id)!.generations.find((g) => g.gen === 1)!.retired_at
    fs.writeFileSync(file, JSON.stringify(reg))
    expect(creds.handoffMacKey(id, 1, 4999, 5000)).toBeNull()
    fs.writeFileSync(file, saved)
    expect(creds.handoffMacKey(id, 1, 4999, 5000)).not.toBeNull()
    creds.revokeCredential('pcap-agent')
    expect(creds.handoffMacKey(id, 2, 999_999)).toBeNull()
    // Revocation ends the retired generation's window too.
    expect(creds.handoffMacKey(id, 1, 4999, 5000)).toBeNull()
  })

  it('revocation is seen by the next verification, ends the grace and removes the file', () => {
    creds.issueCredential({ producer: 'agent-tools', now: 0 })
    const gen1 = bearerOf('agent-tools')
    creds.rotateCredential('agent-tools', 100)
    const gen2 = bearerOf('agent-tools')
    expect(creds.verifyBearer(gen2, 200).ok).toBe(true)  // warms the cache
    expect(creds.revokeCredential('agent-tools', 300)).toBe(true)
    expect(creds.verifyBearer(gen2, 400)).toEqual({ ok: false, reason: 'revoked' })
    expect(creds.verifyBearer(gen1, 400)).toEqual({ ok: false, reason: 'revoked' })
    expect(fs.existsSync(creds.credentialFilePath('agent-tools'))).toBe(false)
    expect(creds.revokeCredential('agent-tools')).toBe(false)
    // A new issue after revocation is a new id; the old bearer stays refused.
    const again = creds.issueCredential({ producer: 'agent-tools' })
    expect(again.id).not.toBe(gen2.split('.')[1])
    expect(creds.verifyBearer(gen2).ok).toBe(false)
  })

  it('a revocation written by another process is seen without a restart', () => {
    creds.issueCredential({ producer: 'legacy' })
    const bearer = bearerOf('legacy')
    expect(creds.verifyBearer(bearer).ok).toBe(true)
    const reg = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'))
    reg.credentials[0].revoked_at = 1
    fs.writeFileSync(REGISTRY, JSON.stringify(reg))
    expect(creds.verifyBearer(bearer)).toEqual({ ok: false, reason: 'revoked' })
  })

  it('a registry that does not parse fails closed and is never overwritten', () => {
    creds.issueCredential({ producer: 'shell' })
    const bearer = bearerOf('shell')
    fs.writeFileSync(REGISTRY, '{"v":1,"credentials":[{')
    expect(creds.verifyBearer(bearer)).toEqual({ ok: false, reason: 'registry-unreadable' })
    expect(() => creds.issueCredential({ producer: 'http-proxy' })).toThrow()
    expect(() => creds.rotateCredential('shell')).toThrow()
    expect(fs.readFileSync(REGISTRY, 'utf8')).toBe('{"v":1,"credentials":[{')
  })

  it('tells a source bearer from an operator token by its prefix', () => {
    expect(creds.looksLikeSourceBearer('rlc1.x')).toBe(true)
    expect(creds.looksLikeSourceBearer('0'.repeat(64))).toBe(false)
  })
  it('holds a lock across each change: a live one waits and refuses, a stale one is taken over', () => {
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 })
    const lock = path.join(DIR, 'registry.lock')
    fs.writeFileSync(lock, '')
    expect(() => creds.issueCredential({ producer: 'shell' })).toThrow(/locked/)
    expect(fs.existsSync(REGISTRY)).toBe(false)
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(lock, old, old)
    expect(creds.issueCredential({ producer: 'shell' }).generation).toBe(1)
    expect(fs.existsSync(lock)).toBe(false)
  })

  it('locks the credentials directory down before any secret is written into it', () => {
    if (posix) {
      // POSIX: a wider existing directory is narrowed to 0700, and a symlink in
      // its place is refused without writing through it.
      fs.mkdirSync(DIR, { recursive: true, mode: 0o755 })
      fs.chmodSync(DIR, 0o755)
      creds.issueCredential({ producer: 'shell' })
      expect(mode(DIR)).toBe(0o700)
      fs.rmSync(DIR, { recursive: true, force: true })
      const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cred-elsewhere-'))
      try {
        fs.symlinkSync(elsewhere, DIR)
        expect(() => creds.issueCredential({ producer: 'shell' })).toThrow(/not a directory/)
        expect(fs.readdirSync(elsewhere)).toEqual([])
      } finally {
        fs.rmSync(DIR, { force: true })
        fs.rmSync(elsewhere, { recursive: true, force: true })
      }
      return
    }
    // Windows: mode bits do nothing; icacls does (test/helpers/icacls.ts records
    // the calls; test/fs-acl.test.ts proves what they do to NTFS). The directory
    // gets the owner-only inheritable grant while it is still empty, so the
    // temp files holding the secret inherit it; then each file is restricted.
    const seen: Array<{ target: string; rights: string; dirHeld: string[] }> = []
    _replaceIcaclsForTests((args) => {
      seen.push({ target: args[0], rights: args[3], dirHeld: fs.existsSync(DIR) ? fs.readdirSync(DIR) : [] })
    })
    try {
      creds.issueCredential({ producer: 'shell' })
      const user = process.env.USERNAME
      expect(seen[0]).toEqual({ target: DIR, rights: `${user}:(OI)(CI)(F)`, dirHeld: [] })
      expect(seen.map((c) => c.target)).toEqual(expect.arrayContaining([REGISTRY, creds.credentialFilePath('shell')]))
      expect(seen.filter((c) => c.target !== DIR).every((c) => c.rights === `${user}:(F)`)).toBe(true)
      // A failed restriction stops the issue: no credential file is left behind.
      fs.rmSync(DIR, { recursive: true, force: true })
      _replaceIcaclsForTests(() => { throw new Error('icacls failed') })
      expect(() => creds.issueCredential({ producer: 'shell' })).toThrow(/icacls failed/)
      expect(fs.existsSync(creds.credentialFilePath('shell'))).toBe(false)
    } finally {
      installIcaclsRecorder()
    }
  })

  it('a registry entry of the wrong shape fails closed, and the error does not quote the file', () => {
    creds.issueCredential({ producer: 'shell' })
    const bearer = bearerOf('shell')
    const reg = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'))
    for (const broken of [
      (r: any) => { r.credentials[0].generations[0].retired_at = '1' },
      (r: any) => { r.credentials[0].kinds = 'shell:command_start' },
      (r: any) => { r.credentials[0].class = 'plugin' },
      (r: any) => { r.credentials.push(structuredClone(r.credentials[0])) }
    ]) {
      const copy = structuredClone(reg)
      broken(copy)
      fs.writeFileSync(REGISTRY, JSON.stringify(copy))
      expect(creds.verifyBearer(bearer)).toEqual({ ok: false, reason: 'registry-unreadable' })
    }
    fs.writeFileSync(REGISTRY, `{"v":1,"mac":"${reg.credentials[0].generations[0].mac_key}",`)
    let message = ''
    try { creds.rotateCredential('shell') } catch (e) { message = (e as Error).message }
    expect(message).toMatch(/not valid JSON/)
    expect(message).not.toContain(reg.credentials[0].generations[0].mac_key)
  })

  it('a same-size rewrite of the registry with the old timestamps is still read', () => {
    creds.issueCredential({ producer: 'shell' })
    const bearer = bearerOf('shell')
    expect(creds.verifyBearer(bearer).ok).toBe(true)
    const text = fs.readFileSync(REGISTRY, 'utf8')
    // Change the credential's id by one character: same size, same mtime.
    const swapped = text.replace(/"id": "([A-Za-z0-9_-]{22})"/, (_m, id: string) => `"id": "${id.slice(0, -1)}${id.endsWith('A') ? 'B' : 'A'}"`)
    expect(swapped.length).toBe(text.length)
    expect(swapped).not.toBe(text)
    const st = fs.statSync(REGISTRY)
    fs.writeFileSync(REGISTRY, swapped)
    fs.utimesSync(REGISTRY, st.atime, st.mtime)
    expect(creds.verifyBearer(bearer)).toEqual({ ok: false, reason: 'invalid' })
  })
})
