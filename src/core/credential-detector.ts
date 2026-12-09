// credential_use producer (docs/design/DESIGN-core-and-capture.md §4d).
//
// "Which credentials did I use, where" is one of the questions an after-action
// review asks most, and the `credential_use` lane had no built-in producer —
// it only ever filled if an external agent posted to it, so by default it was
// always empty. This derives credential use from capture that already runs:
// a `--password` flag, a `-p` of a program whose `-p` is a password, `curl -u
// user:pass`, a token of a known issuer's shape, `user:pass@host` in a URL, an
// `Authorization` header.
//
// ── What it records, and what it must never record ──────────────────────────
//
// It records the FACT of a credential being used and WHERE — the destination
// host, the scheme, the username when visible. It does NOT record the secret.
// The value is masked to its length before it leaves this module, because a
// credential_use event that carried the password in plaintext would put the
// very thing the operator is trying to be careful about into the chain, and
// the chain is the one place bytes are not supposed to live. This is the same
// line redaction-design.md draws: the fact is evidence, the secret is
// liability.
//
// Pure and side-effect-free: the caller (api-server, on the same command and
// header scan that already feeds loot detection) decides when to emit. That
// keeps the detection unit-testable without a capture pipeline, which matters
// because the risk here is a false negative that silently drops a real
// credential use, or a false positive that cries wolf on a flag that was not a
// password.

import { simpleCommands } from './target-extractor'
import { programName } from './terminal-class'
import { compileShape, type SecretShapeId } from './secret-patterns'

export type CredentialKind =
  | 'password_flag'   // a password flag on a command line (--password, -p of some programs, curl -u)
  | 'url_userinfo'    // scheme://user:pass@host
  | 'auth_header'     // Authorization: Basic/Bearer/...
  | 'token_literal'   // a token of a known issuer's shape written on the command line

export interface CredentialUse {
  kind: CredentialKind
  /** The secret, masked to a length hint — never the value itself. */
  masked: string
  /** Auth scheme for auth_header (Basic, Bearer, …). */
  scheme?: string
  /** Where the credential was used, when derivable from the same text. */
  destHost?: string
  /** The username / principal, when visible alongside the secret. */
  userContext?: string
  /** Where the secret sits in the text that was scanned (end exclusive; for a
   *  quoted value, without the quotes). Offsets, not the secret. Absent when a
   *  segment could not be located in the original text. */
  span?: { start: number; end: number }
}

/** Replace a secret with a length-preserving mask, keeping at most a 1-char
 *  hint at each end for very long values so two different secrets do not look
 *  identical in the record — but never enough to reconstruct one. A short
 *  secret is fully masked. */
function mask(secret: string): string {
  const n = secret.length
  if (n === 0) return ''
  if (n <= 6) return '•'.repeat(n)
  return `${secret[0]}${'•'.repeat(n - 2)}${secret[n - 1]} (${n})`
}

type Range = [number, number]

/** The span of a match group, shifted by `base` (where the scanned segment
 *  starts in the whole input; null = unknown, so no span rather than a wrong one). */
function spanOf(base: number | null, range: Range | undefined): CredentialUse['span'] {
  return base === null || !range ? undefined : { start: base + range[0], end: base + range[1] }
}

/** The first group among `groups` that took part in the match. */
function firstGroup(m: RegExpExecArray, groups: number[]): { value: string; range: Range } | null {
  for (const g of groups) {
    const range = m.indices?.[g]
    if (m[g] !== undefined && range) return { value: m[g], range: range as Range }
  }
  return null
}

// Long password/secret flags across the tools a red-teamer actually runs. Matched with a hard boundary after the flag
// name (`=` or whitespace) so `--pass` cannot match inside `--password` via
// alternation backtracking and walk off with the rest of the word as a value.
const LONG_FLAGS = ['password', 'passwd', 'pass', 'pw', 'secret', 'api-key', 'apikey', 'token']

// Programs whose short `-p` IS a password, by the name `programName` reads
// (past `sudo`/`env`/`proxychains`, basename) — the same reading the export's
// `cmd:` question groups use. An allowlist, because for most programs `-p` is a
// port, a path flag or a parameter name (`mkdir -p`, `docker run -p`,
// `sqlmap -p`, `msfvenom -p <payload>`, `cp -p`).
const SHORT_P_IS_A_PASSWORD = new Set([
  'mysql', 'mysqldump', 'mysqladmin', 'mariadb', 'mariadb-dump',
  'mongo', 'mongosh', 'mongodump', 'mongorestore',
  'sshpass', 'hydra', 'medusa',
  'crackmapexec', 'cme', 'nxc', 'netexec', 'evil-winrm', 'smbmap',
  'enum4linux', 'enum4linux-ng', 'ldapdomaindump', 'bloodhound-python',
  'certipy', 'certipy-ad', 'bloodyAD', 'rdesktop',
  '7z', '7za', '7zz'
])

const VALUE = `(?:"([^"]+)"|'([^']+)'|([^\\s]+))`

// The source of each pattern the three command sources use, one string each,
// so credentialRulesDescription() can name them. Each function builds its own
// RegExp from its source: a shared global RegExp would carry `lastIndex`
// between calls.
const LONG_FLAG_SOURCE = `(?:^|\\s)--(?:${LONG_FLAGS.join('|')})(?:=|\\s+)${VALUE}`
const SHORT_P_SOURCE = `(?:^|\\s)-p(?:\\s+${VALUE}|([^\\s-][^\\s]*))`
// curl short options that take no argument, so a cluster of them can precede an
// attached `u`: -s -S -k -v -L -i -I -f -g -G -j -N -O -q -R -Z. Any other
// letter (`-o`, `-x`, `-H`, `-d`…) takes the rest of the token as its own
// argument, so `-ouser:x` is an output file, not a credential.
const CURL_BOOL_SHORT = '[sSkvLiIfgGjNOqRZ]'
// Alternatives: `-<letters>u` + whitespace (separated); `-<bool letters>u`
// directly followed by the value (attached, quoted or not); `--user` or
// `--proxy-user` with `=` or whitespace.
const CURL_USER_SOURCE = `(?:^|\\s)(?:-[A-Za-z]*u\\s+|-${CURL_BOOL_SHORT}*u(?=\\S)|--(?:proxy-)?user(?:=|\\s+))${VALUE}`
const URL_USERINFO_SOURCE = String.raw`(?<![a-z][a-z0-9+.-]*?)([a-z][a-z0-9+.-]*):\/\/([^\s:@/]+):([^\s@/]+)@([^\s/:]+)`

/** Short `-p`: either `-p VALUE` (space) or `-pVALUE` (mysql, no space). */
function fromShortP(text: string, base: number | null, out: CredentialUse[]): void {
  const shortRe = new RegExp(SHORT_P_SOURCE, 'gd')
  let m: RegExpExecArray | null
  while ((m = shortRe.exec(text)) !== null) {
    const got = firstGroup(m, [1, 2, 3, 4])
    if (!got || got.value.startsWith('-')) continue
    // `-p 445` / `-p 80,443` / `-p-` is a port spec, not a password.
    if (/^[\d,\-]+$/.test(got.value)) continue
    const span = spanOf(base, got.range)
    out.push({ kind: 'password_flag', masked: mask(got.value), ...(span ? { span } : {}) })
  }
}

/** curl's `user:password` argument: `-u`, a short cluster ending in `u`
 *  (`-sku`), `--user`, `--proxy-user`, each with `=` or a space; and the value
 *  attached to the short flag (`-uadmin:x`, `-skuadmin:x`, `-u'admin:x'`),
 *  where only argument-less letters may precede the `u`. A value
 *  without a colon has no password in it (curl would prompt), and
 *  `--user-agent` is not `--user`. */
function fromCurlUser(text: string, base: number | null, out: CredentialUse[]): void {
  const re = new RegExp(CURL_USER_SOURCE, 'gd')
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const got = firstGroup(m, [1, 2, 3])
    if (!got) continue
    const colon = got.value.indexOf(':')
    if (colon === -1 || colon === got.value.length - 1) continue
    const secret = got.value.slice(colon + 1)
    const user = got.value.slice(0, colon)
    const span = spanOf(base, [got.range[0] + colon + 1, got.range[1]])
    out.push({
      kind: 'password_flag',
      masked: mask(secret),
      ...(user ? { userContext: user } : {}),
      ...(span ? { span } : {})
    })
  }
}

/** Password/secret arguments on a command line:
 *   --password VALUE | --password=VALUE      (any program)
 *   -p VALUE | -pVALUE                       (programs in SHORT_P_IS_A_PASSWORD)
 *   -u user:pass, -uuser:pass and long forms (curl)
 *
 *  Only lowercase `-p` is a short password flag: mysql uses `-p` for the
 *  password and `-P` for the port, so `-P` is deliberately excluded and a `-p`
 *  whose value is a port spec is skipped. The short forms are read one simple
 *  command at a time, so a line of several commands is covered command by
 *  command, up to the first token `simpleCommands` cannot read: nothing after
 *  that token is scanned for a short `-p` or a curl `-u`. There is no
 *  whole-line fallback. */
function fromCommand(command: string): CredentialUse[] {
  const out: CredentialUse[] = []

  const longRe = new RegExp(LONG_FLAG_SOURCE, 'gd')
  let m: RegExpExecArray | null
  while ((m = longRe.exec(command)) !== null) {
    const got = firstGroup(m, [1, 2, 3])
    if (!got || got.value.startsWith('-')) continue
    out.push({ kind: 'password_flag', masked: mask(got.value), span: spanOf(0, got.range) })
  }

  // Segments come back as text without positions: find each in the original,
  // in order. One that cannot be found is still read, with no span.
  let cursor = 0
  for (const text of simpleCommands(command)) {
    const at = command.indexOf(text, cursor)
    if (at !== -1) cursor = at + text.length
    const base = at === -1 ? null : at
    const program = programName(text.split(/\s+/).filter((w) => w !== ''))
    if (SHORT_P_IS_A_PASSWORD.has(program)) fromShortP(text, base, out)
    else if (program === 'curl') fromCurlUser(text, base, out)
  }
  return out
}

// Shapes of a known issuer's token, found wherever they sit in the text.
const TOKEN_SHAPES: SecretShapeId[] = [
  'aws_access_key', 'github_pat', 'gitlab_pat', 'slack_token', 'npm_token', 'huggingface_token'
]

function fromTokenLiteral(text: string): CredentialUse[] {
  const out: CredentialUse[] = []
  for (const id of TOKEN_SHAPES) {
    const re = compileShape(id)   // a fresh global instance; every shape here is /g
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      out.push({ kind: 'token_literal', masked: mask(m[0]), span: { start: m.index, end: m.index + m[0].length } })
    }
  }
  return out
}

/** `scheme://user:pass@host[:port]` anywhere in the text. */
function fromUrlUserinfo(text: string): CredentialUse[] {
  const out: CredentialUse[] = []
  // The lookbehind is a start guard: a scheme may only begin at the first
  // letter of a run of [a-z0-9+.-]. Without it every letter of the run is a
  // start that re-reads the rest of the run, quadratic on a long run. It is
  // lazy (`*?`): a greedy form walks back to the run's start at every
  // position and is quadratic again. It captures nothing, so group numbers are
  // unchanged. Matches are the same as without it; see
  // test/credential-detector-linear.test.ts.
  const re = new RegExp(URL_USERINFO_SOURCE, 'gid')
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    out.push({
      kind: 'url_userinfo',
      masked: mask(m[3]),
      destHost: m[4],
      userContext: m[2],
      span: spanOf(0, m.indices?.[3] as Range | undefined)
    })
  }
  return out
}

/** `Authorization: Basic <b64>` / `Bearer <token>` / any scheme + token. For
 *  Basic, the base64 often decodes to `user:pass`; we surface the username but
 *  still mask the secret half. */
function fromAuthHeader(text: string, destHost?: string): CredentialUse[] {
  const out: CredentialUse[] = []
  const re = /(?:Authorization|Proxy-Authorization)\s*:\s*([A-Za-z]+)\s+([^\s]+)/gid
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const scheme = m[1]
    const token = m[2]
    let userContext: string | undefined
    if (/^basic$/i.test(scheme)) {
      try {
        const decoded = Buffer.from(token, 'base64').toString('utf-8')
        const i = decoded.indexOf(':')
        if (i > 0 && /^[\x20-\x7e]+$/.test(decoded)) userContext = decoded.slice(0, i)
      } catch { /* not valid base64 — leave userContext undefined */ }
    }
    out.push({ kind: 'auth_header', scheme, masked: mask(token), destHost, userContext, span: spanOf(0, m.indices?.[2] as Range | undefined) })
  }
  return out
}

/** The rules behind the `password_flag`, `url_userinfo` and `token_literal`
 *  sources, as one string: the delivery engine hashes it into its
 *  `policyVersion`, so a change to any flag, program, shape or pattern here
 *  changes that version. `auth_header` is not described: the engine does not
 *  use it. */
export function credentialRulesDescription(): string {
  return JSON.stringify({
    longFlags: LONG_FLAGS,
    shortPPrograms: [...SHORT_P_IS_A_PASSWORD].sort(),
    tokenShapes: TOKEN_SHAPES,
    patterns: {
      longFlag: LONG_FLAG_SOURCE,
      shortP: SHORT_P_SOURCE,
      curlUser: CURL_USER_SOURCE,
      urlUserinfo: URL_USERINFO_SOURCE
    }
  })
}

export interface DetectOptions {
  /** Destination host for auth headers, when the caller knows it (mitmproxy). */
  destHost?: string
  /** Restrict to the sources that make sense for the input. Defaults to all. */
  sources?: CredentialKind[]
}

/**
 * Scan one piece of captured text for credential use. `command`-shaped input
 * (a shell command) should be passed whole; header/body text from mitmproxy
 * can be passed too — the detectors are independent and additive.
 */
export function detectCredentialUse(text: string, opts: DetectOptions = {}): CredentialUse[] {
  if (!text) return []
  const want = opts.sources ? new Set(opts.sources) : null
  const out: CredentialUse[] = []
  if (!want || want.has('password_flag')) out.push(...fromCommand(text))
  if (!want || want.has('url_userinfo')) out.push(...fromUrlUserinfo(text))
  if (!want || want.has('auth_header')) out.push(...fromAuthHeader(text, opts.destHost))
  if (!want || want.has('token_literal')) {
    // A token already reported by another detector (inside a bearer header, a
    // URL's password, a --token value) is one credential, not two.
    const reported = out.filter((u) => u.span)
    for (const t of fromTokenLiteral(text)) {
      const { start, end } = t.span as { start: number; end: number }
      if (!reported.some((u) => (u.span as { start: number; end: number }).start <= start && end <= (u.span as { start: number; end: number }).end)) out.push(t)
    }
  }
  return out
}
