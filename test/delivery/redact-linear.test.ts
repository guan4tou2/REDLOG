// The delivery engine runs in time linear in a leaf, on 128 KiB of adversarial
// text (Spec 077 S51; the bound section of test/credential-detector-linear.test.ts
// is the model).
//
// A synchronous regex cannot be interrupted by the test timeout, so the size is
// small on purpose: a quadratic scan fails in seconds instead of hanging for
// minutes. Every input that holds a credential shape is assembled at run time
// from fragments. One case per input, so a failure names it.

import { describe, expect, it } from 'vitest'
import { deliveryRedactionPolicy, redactForDelivery } from '../../src/core/delivery/redact'

const SIZE = 128 * 1024
const BOUND_MS = 3_000

const rep = (unit: string): string => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE)

const WORD = ['cnry7', 'alpha', '0001'].join('-')
const DENY_LITERAL = ['cnry7', 'bravo', '0002'].join('-')
const LOOT_VALUE = ['cnry7', 'delta', '0003'].join('-')
const DENY_PATTERN = '/^cnry7-[a-z]+-[0-9]+$/'

const BEARER_WORD = ['Bea', 'rer'].join('')
const PEM_HEADER = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')
const PEM_FOOTER = ['-----END', 'RSA PRIVATE KEY-----'].join(' ')
const DB_SCHEME = ['my', 'sql'].join('')
const NAMED_FLAG = ['api', '_key'].join('')
const HEX32 = 'a1'.repeat(16)
// Slice R1b-2. Names that read as secret are built from fragments; the units
// below are built from them, so no line spells such a name before `=`, `:` or a quote.
const N_PW = ['pass', 'word'].join('')
const KW_KEY = ['k', 'ey'].join('')
const PII_HOME = ['', 'home', 'cnry7-opr'].join('/')
const PII_USER = 'cnry7usr'
const PII_HOST = 'cnry7-host'

const INPUTS: Array<[string, string]> = [
  ['a', 'a'],
  ['-', '-'],
  ['x-', 'x-'],
  ['x-a-', 'x-a-'],
  ['x-a-key', 'x-a-key'],
  ['Authorization:', 'Authorization:'],
  ['Authorization: ', 'Authorization: '],
  ['Cookie: a', 'Cookie: a'],
  ['backslash n and cookie: a', '\\ncookie: a'],
  ['backslash n and x-a-', '\\nx-a-'],
  ['backslash n and x-', '\\nx-'],
  ['a quoted cookie with an escaped quote', '"Cookie: \\"'],
  ['double quote', '"'],
  ['single quote', "'"],
  ['backslash', '\\'],
  ['backslash quote', '\\"'],
  ['the bearer word and a space', `${BEARER_WORD} `],
  ['the bearer word, a space and a', `${BEARER_WORD} a`],
  ['a PEM header line', `${PEM_HEADER}\n`],
  ['-----BEGIN ', '-----BEGIN '],
  ['a PEM footer line', `${PEM_FOOTER}\n`],
  ['eyJ', 'eyJ'],
  // A JWT read across line breaks (real and escaped) and a colon-joined hex run.
  ['eyJ and a line break', 'eyJ\n'],
  ['eyJ a dot and an escaped break', 'eyJabc.\\n'],
  ['a base64url run broken by lines', 'eyJabcdefghij.klmnopqrstu\n  '],
  ['32 hex and a colon', `${HEX32}:`],
  ['a line of 32 hex, a colon and a word', `${HEX32}:a\n`],
  ['a name, spaces and =', `${N_PW}  = `],
  // The escape level a value is read at (a JSON string's quote and its
  // backslashes), cracked-hash lines after escaped breaks and `$NT$`, and
  // quoted (`> `) JWT lines.
  ['a JSON string with a cookie and escaped breaks', '{"r":"Cookie: a\\n'],
  ['a JSON string with a cookie and backslash runs', '{"r":"Cookie: \\\\\\n'],
  ['32 hex after an escaped break, a colon and a word', `\\n${HEX32}:a`],
  ['$NT$, 32 hex, a colon and a word', `$NT$${HEX32}:a`],
  ['a user, 32 hex, a colon and a word', `u:${HEX32}:a\\n`],
  ['an indent, 32 hex and a colon', `  ${HEX32}:a`],
  ['a quoted JWT line', 'eyJabc.\n> '],
  // Follow-up scans: a cracked-hash line after a string's quote or an escaped
  // tab, an AWS table, AWS `name= value`, and URL-encoded runs decoded twice.
  ['an array string, 32 hex and a colon', `,"${HEX32}:a`],
  ['an escaped tab, 32 hex and a colon', `\\t${HEX32}:a`],
  ['an AWS table header cell', '| SecretAccessKey |'],
  ['an AWS table header cell and an escaped break', '| SecretAccessKey |\\n'],
  ['an AWS table name and a rule line', 'SessionToken |\n+-+\n'],
  ['an AWS name, = and a blank', 'aws_session_token= '],
  ['a percent run', '%25e6%a9'],
  ['a JSON string, an escaped quote and 32 hex', `:"\\"${HEX32}:a`],
  ['nested JSON string openings', ':"\\":\\"'],
  ['a JSON key, a string and 32 hex', `{"md5":"${HEX32}:a`],
  ['escaped backslashes and t before 32 hex', `\\\\t${HEX32}`],
  ['a real tab, 32 hex and a colon', `\t${HEX32}:a`],
  ['a table row in a JSON string', '"| SecretAccessKey | a |\\r\\n'],
  ['a box-drawn table header', '│ SecretAccessKey │ x │\n'],
  ['an AWS name, = and a quote', 'aws_session_token= "'],
  ['openings that never close', ':\\":\\\\\\":"'],
  ['a hash label, a tab, 32 hex and a path', `md5\t${HEX32}:/`],
  ['backslash runs and n in a table row', '| SecretAccessKey | \\\\\\\\n'],
  ['an AWS name, = and an escaped quote', 'aws_session_token= \\"'],
  ['a hash key, 32 hex and path segments', `{"md5":"${HEX32}:./a/`],
  ['a hash key, 32 hex and slashes', `{"md5":"${HEX32}:////`],
  ['an AWS key row and blank rows', '| AccessKeyId | x |\n\n'],
  ['a broken percent run', '%e6%'],
  ['sk-', 'sk-'],
  ['$1$', '$1$'],
  ['a:$', 'a:$'],
  ['://', '://'],
  ['a://b:c@', 'a://b:c@'],
  ['a database scheme and ://', `${DB_SCHEME}://`],
  ['32 hex characters and a colon', `${HEX32}:`],
  ['=', '='],
  ['a named-value name and =', `${NAMED_FLAG}=`],
  ['a newline', '\n'],
  ['a space', ' '],
  ['A', 'A'],
  ['the token alphabet', 'Aa0_-./+='],
  ['a name run with dots and brackets', 'a.b[0]%'],
  ['a secret name and =', `${N_PW}=`],
  ['a secret name and a colon and a space', `${N_PW}: `],
  ['a secret name, a colon, a space and a quote', `${N_PW}: "`],
  ['backslash n and a name character', '\\na'],
  ['a quote and a name character', '"a'],
  ['a quoted secret name, a colon and a quote', `"${N_PW}":"`],
  ['a quoted name and a space', '"a" '],
  ['a quote, a name and backslashes', '"a\\\\'],
  ['a1', 'a1'],
  ['40 hex characters and g', `${'a1'.repeat(20)}g`],
  ['32 hex characters and a space', `${HEX32} `],
  ['the key word, 31 hex characters and a space', `${KW_KEY} ${'a1'.repeat(15)}a `],
  ['the first half of the home value', PII_HOME.slice(0, Math.floor(PII_HOME.length / 2))],
  ['the user value and a letter', `${PII_USER}x`]
]

describe('redactForDelivery is linear on 128 KiB of adversarial input', () => {
  const policy = deliveryRedactionPolicy({ denylist: [DENY_LITERAL, DENY_PATTERN], lootValues: [LOOT_VALUE], pii: { home: PII_HOME, user: PII_USER, host: PII_HOST } })
  for (const [name, unit] of INPUTS) {
    it(`128 KiB of ${name} finishes within ${BOUND_MS / 1000} s`, () => {
      const text = rep(unit)
      const t0 = performance.now()
      redactForDelivery({ agentType: 'shell', data: { command: text } }, policy)
      const ms = performance.now() - t0
      expect(ms, `${name}: ${Math.round(ms)} ms`).toBeLessThan(BOUND_MS)
    }, 60_000)
  }
})

// A run of `<hash>:<hash>:…` on one line: every hash after the first follows a
// colon and is followed by one, so each is a cracked-hash line whose cleartext
// runs to the line's end. Read once, 1 MiB takes well under a second; read
// again from each hash, it took about 0.8 s at 128 KiB and four times longer per
// doubling, which the 128 KiB bound above did not catch.
describe('a cracked-hash cleartext is read once', () => {
  it(`1 MiB of 32 hex and a colon finishes within ${BOUND_MS / 1000} s`, () => {
    const policy = deliveryRedactionPolicy({ denylist: [DENY_LITERAL], lootValues: [] })
    const unit = `${HEX32}:`
    const text = unit.repeat(Math.ceil((1024 * 1024) / unit.length))
    const t0 = performance.now()
    redactForDelivery({ agentType: 'shell', data: { command: text } }, policy)
    const ms = performance.now() - t0
    expect(ms, `${Math.round(ms)} ms`).toBeLessThan(BOUND_MS)
  }, 120_000)
})

// The AWS table scan: every header row looks up to four rows ahead and every
// row is cut once, so 1 MiB of header and rule rows stays linear.
describe('an AWS CLI table is read once per row', () => {
  for (const [name, unit] of [
    ['header and rule rows', '| AccessKeyId | SecretAccessKey |\n+--+--+\n'],
    ['header rows in a JSON string', '| SessionToken | Status |\\r\\n'],
    ['one long header row', '| SecretAccessKey '],
    ['header rows with value rows', '| AccessKeyId | SecretAccessKey |\n| a | b |\n'],
    ['header and value rows with quoted cells', '| "Note" | SecretAccessKey |\n| say "hi" | b |\n'],
    ['header rows in a JSON string with escaped quotes', '| \\"Note\\" | SecretAccessKey |\\n'],
    ['double rule rows', '║ SecretAccessKey ║ x ║\n╠══╬══╣\n'],
    ['header rows with blank rows', '| SessionToken | a |\n\n\n'],
    ['key-and-value rows', '| SecretAccessKey | v |\n| AccessKeyId | w |\n'],
    ['JSON-string rows with escaped quotes in value cells', '| SecretAccessKey |\\n| \\"x\\" |\\n'],
    ['header and value rows with other borders', '|| SecretAccessKey | SessionToken ||\n| v1 | v2 |\n'],
    ['JSON strings closed before a column name', '{"a":"| SecretAccessKey"} SecretAccessKey" ']
  ] as const) {
    it(`1 MiB of ${name} finishes within ${BOUND_MS / 1000} s`, () => {
      const policy = deliveryRedactionPolicy({ denylist: [DENY_LITERAL], lootValues: [] })
      const text = unit.repeat(Math.ceil((1024 * 1024) / unit.length))
      const t0 = performance.now()
      redactForDelivery({ agentType: 'shell', data: { command: text } }, policy)
      const ms = performance.now() - t0
      expect(ms, `${Math.round(ms)} ms`).toBeLessThan(BOUND_MS)
    }, 120_000)
  }
})

// The other scans of the masking series (string levels, quoted AWS values,
// cracked-hash columns and listings, percent-decoded URL runs), 1 MiB each.
describe('each masking scan is linear at 1 MiB', () => {
  for (const [name, unit] of [
    ['nested JSON strings', '{"a":"{\\"b\\":\\"{\\\\\\"c\\\\\\":'],
    ['quoted AWS values after = ', 'aws_secret_access_key= \\"v\\" '],
    ['cracked-hash lines after blanks and tabs', `md5 \t \t${HEX32}:a\n`],
    ['hash listings with path segments', `{"md5":"${HEX32}:./a/b"} `],
    ['hash keys with one-segment paths', `{"id":"${HEX32}:/x"} `],
    ['percent-encoded URL runs', 'https://example.com/?q=%25%34%31%25 ']
  ] as const) {
    it(`1 MiB of ${name} finishes within ${BOUND_MS / 1000} s`, () => {
      const policy = deliveryRedactionPolicy({ denylist: [DENY_LITERAL], lootValues: [] })
      const text = unit.repeat(Math.ceil((1024 * 1024) / unit.length))
      const t0 = performance.now()
      redactForDelivery({ agentType: 'shell', data: { command: text } }, policy)
      const ms = performance.now() - t0
      expect(ms, `${Math.round(ms)} ms`).toBeLessThan(BOUND_MS)
    }, 120_000)
  }
})

// One table cell that is a long backslash run, after or before the column
// name: a cell's quotes are stripped by hand, so a run is read once (a regex
// with an unanchored `\\*"$` read it once per position). The same for a rule
// row of a long run of blanks and box characters, and for the 64-character
// window the JSON-key and tab-label checks read.
describe('one huge cell is read once', () => {
  const N = 1024 * 1024
  for (const [name, text] of [
    ['a column name and a backslash run', `| SecretAccessKey ${'\\'.repeat(N)}`],
    ['a backslash run and a column name', `| ${'\\'.repeat(N)} SecretAccessKey |`],
    ['a column name, a backslash run and a quote', `| SecretAccessKey ${'\\'.repeat(N)}x`],
    ['a header and a rule row of blanks and bars', `| SecretAccessKey | x |\n${' ─'.repeat(N / 2)}x`],
    ['a JSON key with a backslash run before 32 hex', `{"md5${'\\'.repeat(N)}":"${HEX32}:a`],
    ['many named columns over a row with other borders', `${'| SecretAccessKey '.repeat(N / 18)}|\n${'| x '.repeat(N / 18 + 5)}`],
    ['many named columns over a row of as many cells with other borders', `${'|| SecretAccessKey '.repeat(N / 19)}||\n${'| x '.repeat(N / 19)}|`],
    ['many named columns over a short row with other borders', `${'| SecretAccessKey '.repeat(N / 18)}|\n|| x || y ||`],
    ['many escaped quotes in a JSON-string value row', `{"o":"| SecretAccessKey | x |\\n| ${'\\"'.repeat(N / 2)} |"}`],
    ['tabs and escaped tabs before 32 hex', `md5${'\t\\t'.repeat(N / 3)}${HEX32}:a`]
  ] as const) {
    it(`1 MiB: ${name} finishes within ${BOUND_MS / 1000} s`, () => {
      const policy = deliveryRedactionPolicy({ denylist: [DENY_LITERAL], lootValues: [] })
      const t0 = performance.now()
      redactForDelivery({ agentType: 'shell', data: { command: text } }, policy)
      const ms = performance.now() - t0
      expect(ms, `${Math.round(ms)} ms`).toBeLessThan(BOUND_MS)
    }, 120_000)
  }
})

// Round 2, item 1: the name rule is tested where a name is introduced, once.
describe('redactForDelivery walks a structure in time linear in its size (round 2)', () => {
  const LONG_KEY = 'k'.repeat(96 * 1024)
  const timed = (label: string, data: Record<string, unknown>): void => {
    it(`${label} finishes within ${BOUND_MS / 1000} s`, () => {
      const policy = deliveryRedactionPolicy({ denylist: [DENY_LITERAL], lootValues: [LOOT_VALUE] })
      const t0 = performance.now()
      redactForDelivery({ agentType: 'shell', data }, policy)
      const ms = performance.now() - t0
      expect(ms, `${label}: ${Math.round(ms)} ms`).toBeLessThan(BOUND_MS)
    }, 60_000)
  }
  timed('a 96 KiB key over an array of 8192 numbers', { [LONG_KEY]: Array.from({ length: 8192 }, () => 1) })
  timed('a 96 KiB key over an array of 8192 one-character strings', { [LONG_KEY]: Array.from({ length: 8192 }, () => 'a') })
  timed('a 96 KiB key over 64 arrays of 128 numbers', { [LONG_KEY]: Array.from({ length: 64 }, () => Array.from({ length: 128 }, () => 1)) })
  timed('an object of 4096 distinct 32-character keys', Object.fromEntries(Array.from({ length: 4096 }, (_, i) => [`key-${String(i).padStart(28, '0')}`, 'v'])))
})

// Spec 077 slice R2a-2: literals that start alike must not pile into one bucket
// of the prefilter's index. Each case is 10,000 literals over one leaf: 128 KiB,
// except L3, which is smaller.
describe('redactForDelivery with 10,000 literals that start alike (R2a-2)', () => {
  const LITERALS = 10_000
  const timedLiterals = (label: string, literals: string[], leaf: string, check: (out: ReturnType<typeof redactForDelivery>, plain: ReturnType<typeof redactForDelivery>) => void): void => {
    it(`${label} finishes within ${BOUND_MS / 1000} s`, () => {
      expect(new Set(literals).size).toBe(literals.length)
      const policy = deliveryRedactionPolicy({ denylist: literals, lootValues: [] })
      expect(policy.literalIndex).not.toBeNull()
      const row = { agentType: 'shell', data: { command: leaf } }
      const t0 = performance.now()
      const out = redactForDelivery(row, policy)
      const ms = performance.now() - t0
      expect(ms, `${label}: ${Math.round(ms)} ms`).toBeLessThan(BOUND_MS)
      check(out, redactForDelivery(row, { ...policy, literalIndex: null }))
    }, 60_000)
  }
  const counter = (i: number, width: number): string => String(i).padStart(width, '0')
  const lowerBase36 = (i: number, width: number): string => i.toString(36).padStart(width, '0')

  const SHARED = 'sharedprefix-x'
  timedLiterals('L1: a 14-character shared prefix and a 6-digit counter, over the prefix repeated',
    Array.from({ length: LITERALS }, (_, i) => SHARED + counter(i, 6)), rep(SHARED),
    (out) => { expect(out.replacements).toEqual([]) })

  timedLiterals('L2: six of one letter and a distinct suffix, over that letter repeated',
    Array.from({ length: LITERALS }, (_, i) => 'a'.repeat(6) + lowerBase36(i, 8)), rep('a'),
    (out) => { expect(out.replacements).toEqual([]) })

  const L3 = Array.from({ length: LITERALS }, (_, i) => 'abcdef' + counter(i, 8))
  // Every literal of L3 is present and its regex scans the whole leaf: that cost is the regexes', not the index's, so the leaf is smaller.
  const L3_SIZE = 32 * 1024
  const placed = L3.slice(0, Math.floor((L3_SIZE + 1) / (L3[0].length + 1)))
  timedLiterals('L3: literals sharing their first 6 characters, all present in the leaf', L3, placed.join(' '),
    (out, plain) => {
      expect(out.hits).toEqual([{ field: '/command', rule: 'denylist', count: placed.length }])
      expect(out).toEqual(plain)
    })
})
