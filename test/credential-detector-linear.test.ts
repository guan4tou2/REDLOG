// The URL-userinfo scan in detectCredentialUse runs in time linear in its
// input, and the start guard that made it so changed no match.
//
// detectCredentialUse runs on every shell command at write time, on the main
// thread. The pattern `([a-z][a-z0-9+.-]*):\/\/…` can begin a scheme at every
// letter of a run of [a-z0-9+.-], and each start re-read the rest of the run
// before it learned that no `://` follows: 64 KiB of the letter `a` took about
// 3 s. The guard `(?<![a-z][a-z0-9+.-]*?)` lets a scheme begin only at the
// first letter of a run (same technique as src/core/secret-patterns.ts).
//
// `OLD_USERINFO` is the pattern as it was, kept as the reference; the
// equivalence tests compare at the function's level. Inputs with a password
// are assembled at run time from fragments, with a canary word as the password part.

import { describe, expect, it } from 'vitest'
import { detectCredentialUse, type CredentialUse } from '../src/core/credential-detector'

// The pattern before the guard, source and flags verbatim.
const OLD_USERINFO = /([a-z][a-z0-9+.-]*):\/\/([^\s:@/]+):([^\s@/]+)@([^\s/:]+)/gid

const CANARY = ['cnry7', 'alpha', '0001'].join('-')
const CANARY2 = ['cnry7', 'bravo', '0002'].join('-')
const url = (scheme: string, user: string, word: string, host: string): string => [scheme, '://', user, ':', word, '@', host].join('')

type Entry = Omit<CredentialUse, 'masked'>

/** What the old pattern finds, shaped as the function reports it. */
function expected(text: string): Entry[] {
  const re = new RegExp(OLD_USERINFO.source, OLD_USERINFO.flags)
  const out: Entry[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const [start, end] = (m as RegExpExecArray & { indices: Array<[number, number]> }).indices[3]
    out.push({ kind: 'url_userinfo', destHost: m[4], userContext: m[2], span: { start, end } } as Entry)
  }
  return out
}
function actual(text: string): Entry[] {
  return detectCredentialUse(text, { sources: ['url_userinfo'] }).map((u) => {
    const { masked: _masked, ...rest } = u
    return rest as Entry
  })
}
function expectSame(text: string): number {
  const want = expected(text)
  expect({ text, found: actual(text) }).toEqual({ text, found: want })
  return want.length
}

/** Deterministic PRNG (mulberry32), so a failure names a reproducible input. */
function prng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const REALISTIC: string[] = [
  url('https', 'admin', CANARY, 'db.internal'),
  url('postgres', 'admin', CANARY, 'db.internal:5432/app'),
  url('mysql', 'root', CANARY, 'db') + ' ' + url('redis', 'cache', CANARY2, 'cache:6379'),
  `curl ${url('https', 'a', CANARY, 'h.test')} && curl ${url('http', 'b', CANARY2, 'g.test')}`,
  '1' + url('http', 'u', CANARY, 'host'),
  'xx' + url('http', 'u', CANARY, 'host'),
  'abc1' + url('http', 'u', CANARY, 'host'),
  '9.-+' + url('http', 'u', CANARY, 'host'),
  url('HTTPS', 'u', CANARY, 'HOST.TEST'),
  url('Http', 'u', CANARY, 'host'),
  url('git+ssh', 'git', CANARY, 'git.test/r.git'),
  url('svn.ssh', 'git', CANARY, 'git.test'),
  url('a-b', 'git', CANARY, 'git.test'),
  `"${url('https', 'u', CANARY, 'h.test/x')}"`,
  `'${url('https', 'u', CANARY, 'h.test/x')}'`,
  JSON.stringify({ dsn: url('postgres', 'u', CANARY, 'h/db'), other: url('https', 'v', CANARY2, 'h2') }),
  `{"a":"${url('ftp', 'u', CANARY, 'h')}"}`,
  'see https://host.test/a and ftp://host.test:21/b',
  'https://host.test:8443/x',
  'mailto:user@host.test',
  'ssh://user@host.test',
  'https://user:@host.test',
  'https://:' + CANARY + '@host.test',
  '',
  `${url('http', 'a', CANARY, 'h')}\n${url('http', 'b', CANARY2, 'h')}\n\n${url('http', 'c', CANARY, 'h')}`,
  `line one\nhttp://x\n${url('https', 'u', CANARY, 'h')}\nlast`,
  '://u:' + CANARY + '@h',
  'é' + url('http', 'u', CANARY, 'h'),
  '_' + url('http', 'u', CANARY, 'h')
]

describe('the start guard changes no match of the URL-userinfo scan', () => {
  it(`finds the same entries, spans and order as the old pattern on ${REALISTIC.length} realistic inputs`, () => {
    let found = 0
    for (const text of REALISTIC) found += expectSame(text)
    found += expectSame(REALISTIC.join('\n'))
    found += expectSame(REALISTIC.join(' '))
    expect(found).toBeGreaterThan(REALISTIC.length)
  })

  it('finds the same entries on 20,000 seeded random strings, at least 100 of which match', () => {
    const rnd = prng(0xc12ed)
    const piece = url('h', 'u', CANARY, 'h')
    const pieces = ['a', 'B', 'z', '1', '9', '+', '.', '-', ':', '/', '@', ' ', '\n', '://', 'http', 'ssh', 'x', url('s', 'u', CANARY, 'h'), url('http', 'us', 'pw', 'host'), piece, '_', 'é', '"']
    let withMatch = 0
    for (let i = 0; i < 20_000; i++) {
      const n = 1 + Math.floor(rnd() * 40)
      const text = Array.from({ length: n }, () => pieces[Math.floor(rnd() * pieces.length)]).join('')
      if (expectSame(text) > 0) withMatch++
    }
    expect(withMatch).toBeGreaterThanOrEqual(100)
  })

  it('masked never holds the secret', () => {
    for (const text of REALISTIC) {
      for (const u of detectCredentialUse(text, { sources: ['url_userinfo'] })) {
        expect(u.masked, text).not.toContain(CANARY)
        expect(u.masked, text).not.toContain(CANARY2)
      }
    }
  })
})

// ─── Work bound ─────────────────────────────────────────────────────────────

const rep = (s: string, n: number): string => s.repeat(Math.ceil(n / s.length)).slice(0, n)
const SIZE = 128 * 1024
const UNITS: Array<[string, string]> = [
  ['a', 'a'], ['1', '1'], ['1a', '1a'], ['a.', 'a.'], ['a://', 'a://'], ['a://b:', 'a://b:'], ['-', '-'], ['-p', '-p'],
  ['--token ', '--token '], ['--password=', '--password='], ['-u ', '-u '], ['spaces', ' '],
  ["'", "'"], ['"', '"'], ['`', '`'], ['(', '('], ['$(', '$('],
  // curl's attached `-u`: a cluster of flags, and an opening quote that never closes.
  [' -su', ' -su'], [' -sku', ' -sku'], [" -u'", " -u'"]
]
const INPUTS: Array<[string, string]> = [
  ...UNITS.slice(0, 12).map(([name, unit]): [string, string] => [name, rep(unit, SIZE)]),
  ['Authorization: + spaces', 'Authorization:' + ' '.repeat(SIZE)],
  ...UNITS.slice(12).map(([name, unit]): [string, string] => [name, rep(unit, SIZE)])
]

describe('detectCredentialUse is linear on 128 KiB of adversarial input', () => {
  // A linear scan of 128 KiB takes milliseconds. With the old pattern 64 KiB
  // of `a` took about 3.7 s, so 128 KiB takes about 15 s and fails this bound.
  // The size is small on purpose: a synchronous regex cannot be interrupted by
  // the test timeout, so a larger input would hang the job for minutes instead
  // of failing. The bound is far above linear time, so a slow runner does not
  // trip it.
  const BOUND_MS = 3_000
  for (const [name, text] of INPUTS) {
    it(`128 KiB of ${name} finishes within ${BOUND_MS / 1000} s`, () => {
      const t0 = performance.now()
      detectCredentialUse(text)
      const ms = performance.now() - t0
      expect(ms, `${name}: ${Math.round(ms)} ms`).toBeLessThan(BOUND_MS)
    }, 60_000)
  }
})
