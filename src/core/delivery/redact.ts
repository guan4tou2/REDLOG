// The delivery masking engine (Spec 077 FR-050 to FR-052, revision S46, slice R1).
//
// One pure function walks every string of a delivered row's `data`, at any
// depth, and replaces what the policy names with `[REDACTED:<rule id>]`. It
// reads no database and keeps no state between calls. The file export paths
// supply its policy and any saved text.
//
// Rules. The header-name rule reads a leaf's NAME and comes first: a leaf or
// container whose name matches is replaced whole, and inside it no other rule
// runs. Every other rule is a TEXT rule: a function from the leaf's original
// text to spans. `scanLeaf` collects the spans of every text rule, merges them
// (see `mergeSpans`) and builds the output once, so rules never see each
// other's output and replaced text is never scanned again.
//
// A leaf's name is its key; an array element inherits the array's name; in a
// `[name, value]` pair (an array of two whose first element is a string,
// itself an array element) the value is named by the first element; in a
// `{ name, value }` object that is an array element, `value` is named by the
// text of `name`.
//
// The walk (`visit`) does not know which rules exist: a later rule is one more
// function that `scanLeaf` calls. The text rules of this slice: the operator's
// denylist (literals, and `/…/` patterns tested per token), loot values,
// header lines inside text, the credential detector's three sources, the loot
// and token shapes of secret-patterns.ts, private-key blocks and bearer
// values, `name=value` and `name: value` text, quoted `"name": "value"` pairs,
// hex runs after a key word, and the operator's own identifiers (`pii`).
//
// The `named` rule reads a NAME with `isSecretName`: a name is secret when its
// letters, squashed, contain one of ten words (`password`, `apikey`, …), or when
// one of its words, split at separators and case changes, is one of twelve
// (`token`, `pwd`, `sid`, …); `key`, `code`, `id`, `user` and `hash` are not
// names on their own. A key is read as a name where the header-name rule reads
// it, and a name in text is read at its own value. One closed table exempts a
// root key from the name rule (`NAMED_EXEMPT_ROOT_KEYS`); the text rules still
// read that key's text.
//
// Left out on purpose: `unredactable[]` (FR-050) comes with attachments. It is
// absent here, not zeroed.
//
// Contract of the walk:
//   - `row.data` is never mutated. Unchanged subtrees are returned by
//     reference, a container on the path to a changed leaf is copied, and when
//     nothing is replaced `data` itself comes back.
//   - Any replacement drops the top-level `redactions` key: those are write-time
//     positions, wrong after a replacement.
//   - Keys, numbers, booleans, null and empty strings are never scanned.
//   - `data` is depth 1; a container deeper than MAX_WALK_DEPTH (256) is replaced whole.

import { createHash } from 'crypto'
import { literalAtAnyEscaping, operatorPiiReplacements } from './pii'
import { credentialRulesDescription, detectCredentialUse, type CredentialKind } from '../credential-detector'
import { DETECT_AS_LOOT, SECRET_SHAPES, type SecretShapeId } from '../secret-patterns'
import { KEY_CHANGE_FIELDS, KEY_CHANGE_SUBTYPE, keyChangeShapeProblem } from '../signer-keys'
import { isContentFreeGap } from '../gap-contract'
import { runBounded } from '../bounded-regex'

export type RedactionRuleId =
  | 'denylist' | 'loot' | 'header' | 'cookie' | 'too-deep'
  | 'password-flag' | 'userinfo' | 'bearer' | 'token' | 'private-key'
  | 'named' | 'hex-key' | 'pii'

/** The 13 ids in declaration order (an object keeps the order of its keys); a
 *  typed record, so this list cannot drift from the type. */
const RULE_IDS: Readonly<Record<RedactionRuleId, true>> = {
  denylist: true, loot: true, header: true, cookie: true, 'too-deep': true,
  'password-flag': true, userinfo: true, bearer: true, token: true, 'private-key': true,
  named: true, 'hex-key': true, pii: true
}

/** Rules represented in a file field after masking. */
export function redactionMarkerRules(text: string, before: unknown): RedactionRuleId[] {
  const marker = /\[REDACTED:([a-z-]+)\]/g
  const existing = new Map<string, number>()
  if (typeof before === 'string') {
    for (const match of before.matchAll(marker)) existing.set(match[1], (existing.get(match[1]) ?? 0) + 1)
  }
  const rules = new Set<RedactionRuleId>()
  for (const match of text.matchAll(marker)) {
    const count = existing.get(match[1]) ?? 0
    if (count > 0) existing.set(match[1], count - 1)
    else if (Object.hasOwn(RULE_IDS, match[1])) rules.add(match[1] as RedactionRuleId)
  }
  return [...rules]
}

type TextRuleId = Exclude<RedactionRuleId, 'too-deep'>

/** Who wins when two spans start at the same place: the lower rank. A rule
 *  that knows the context (a header line, a flag, a URL) comes before a generic
 *  shape, so a value reads as the same rule in text as it does as a key's value
 *  (S51 point 3). */
const TIE_ORDER: Readonly<Record<TextRuleId, number>> = {
  denylist: 0, 'private-key': 1, cookie: 2, header: 3, userinfo: 4, 'password-flag': 5,
  named: 6, bearer: 7, token: 8, loot: 9, 'hex-key': 10, pii: 11
}

/** What the caller knows. A denylist entry that starts with `/`, ends with `/`
 *  and is longer than 2 characters is a PATTERN, read as `redaction.ts` reads
 *  it and matched per token of 16 or more characters (a shorter value needs a
 *  literal entry); one that does not compile makes `deliveryRedactionPolicy`
 *  throw. Every other entry is a literal: any length, any position, and only
 *  the literal itself is replaced. */
export interface DeliveryRedactionInput {
  denylist: readonly string[]
  lootValues: readonly string[]
  /** The operator's identifiers (home path, user name, host name), as the
   *  caller read them. Absent: the `pii` rule does nothing. A member that is
   *  absent or not a string is not a rule; the engine never asks the operating
   *  system. */
  pii?: { home?: string; user?: string; host?: string }
}

interface CompiledLiteral {
  rule: 'denylist' | 'loot'
  /** Compiled once from literalAtAnyEscaping, flag `g`; literalSpans resets
   *  `lastIndex` before each scan. */
  re: RegExp
}

/** Built once per delivery by deliveryRedactionPolicy(); opaque to callers.
 *  Every regex is compiled here and not at module load, and every one with the
 *  `g` flag is reset (`lastIndex = 0`) before each scan. */
export interface DeliveryRedactionPolicy {
  /** In no particular order: every match of every literal is collected and
   *  merged, so the order literals are tried in cannot change the result. */
  readonly literals: readonly CompiledLiteral[]
  /** The literal mask words in their NFC and NFD forms, searched in the text
   *  a URL-encoded run decodes to (see encodedWordSpans). */
  readonly maskWords: readonly string[]
  /** A prefilter over `literals`, or null below PREFILTER_MIN_LITERALS. It only
   *  skips literals whose regex cannot match a leaf; the output is the same
   *  with or without it (see buildLiteralIndex). */
  readonly literalIndex: LiteralIndex | null
  /** The denylist's `/…/` entries, compiled without flags, each once. */
  readonly denyPatterns: readonly RegExp[]
  /** One per `DETECT_AS_LOOT` entry, in its order. */
  readonly lootShapes: ReadonlyArray<{ re: RegExp; group: number }>
  readonly tokenShapes: readonly RegExp[]
  readonly headerLine: RegExp
  readonly bearer: RegExp
  readonly pemHeader: RegExp
  readonly pemFooter: RegExp
  readonly longRun: RegExp
  /** `name=value` and `name: value`; flag `g`. */
  readonly assign: RegExp
  /** `"name": "value"` at any escaping level; flag `g`. */
  readonly keyed: RegExp
  readonly hexRun: RegExp
  /** Flag `i`, no `g`: only `.test` is used on it. */
  readonly hexKeyword: RegExp
  /** `jwt_three_segment`, for a JWT read across a line break. */
  readonly jwtWhole: RegExp
  /** The patterns `operatorPiiReplacements` builds, flag `g`; empty without `pii`. */
  readonly pii: readonly RegExp[]
  /** Exactly one marker of any rule id. */
  readonly marker: RegExp
  /** First 12 hex characters of the sha256 of the BUILT-IN rules' description.
   *  The same for every input: the operator's values are not in it. */
  readonly policyVersion: string
}

/** Literal positions (in `literals`) under the hash of one K-gram of their
 *  anchor; `always` runs on every leaf. */
interface LiteralIndex {
  readonly always: readonly number[]
  readonly buckets: ReadonlyMap<number, readonly number[]>
  readonly anchors: readonly string[]
  /** Where in its anchor the gram a literal is bucketed under starts; aligned with `anchors`. */
  readonly offsets: readonly number[]
}

export interface Replacement { field: string; sha256: string }
export interface RedactionHit { field: string; rule: RedactionRuleId; count: number }
export interface RedactionOutcome {
  data: Record<string, unknown>
  replacements: Replacement[]
  hits: RedactionHit[]
}

/** A container below this depth (`data` being 1) is not walked. Stored rows are
 *  bounded at 64 by the writer; this bounds the recursion for anything else. */
const MAX_WALK_DEPTH = 256
const TOO_DEEP_TEXT = '[REDACTED:too-deep]'
/** The longest marker, `[REDACTED:password-flag]`. */
const MAX_MARKER_LENGTH = 24

/** The receiver's own four keys (the test compares them with
 *  RESERVED_DATA_KEYS), the links to other rows, and the write-time positions:
 *  at the root, the whole subtree is left alone. */
const SUBTREE_ROOT_KEY = /^(?:_ingest|_raw|_clock_anomaly|_source_time_rejected|_causes|redactions)$/
/** At the root, a string under one of these keys is left alone. */
const LEAF_ROOT_KEY = /^(?:subtype|markerId)$/
/** In a root `*_ref` object, a string under one of these keys is left alone. */
const REF_MEMBER = /^(?:file|sha256|encoding)$/
/** Root keys never rewritten for one kind, keyed `<agentType>:<subtype>`. */
const KIND_SUBTREE_ROOT_KEYS: Readonly<Record<string, readonly string[]>> = {
  'system:delivery_mark': ['selector'],
  [`system:${KEY_CHANGE_SUBTYPE}`]: KEY_CHANGE_FIELDS
}

/** The leaves that are never rewritten, one entry per rule, each with its reason. */
export const NEVER_REWRITTEN: ReadonlyArray<{ where: string; reason: string }> = [
  { where: '/_ingest, /_raw, /_clock_anomaly, /_source_time_rejected (subtree)', reason: 'The receiver writes these four keys itself, and rewriting them would break the stamp and raw-sidecar checks that read them.' },
  { where: '/_causes (subtree)', reason: 'It holds links to other rows, and a rewritten link points at nothing.' },
  { where: '/subtype (leaf)', reason: 'It is the kind of the row, and a rewritten kind makes the row unreadable to everything that routes on it.' },
  { where: '/markerId (leaf)', reason: 'It links an amendment to its mark, and a rewritten id detaches the amendment.' },
  { where: '/redactions (subtree)', reason: 'These are write-time positions and are never scanned; they are dropped from a row that had anything else replaced.' },
  { where: '/<name>_ref/file, /<name>_ref/sha256, /<name>_ref/encoding (leaves)', reason: 'They point at a stored body and carry its checksum, and a rewritten pointer or checksum fails the verifier; other members of the object are scanned.' },
  { where: '/selector (subtree, system:delivery_mark rows only)', reason: 'It names the rows a mark covers by id, and rewriting it changes what the mark covers.' },
  { where: '/publicKey, /previousPublicKey, /fingerprint, /reason, /endorsement (system:signing_key_added rows that carry nothing else and a known reason)', reason: 'A signing-key change is read by every verifier for what it says; a rewritten key, fingerprint or endorsement fails it, and it holds public keys and signatures, no evidence.' },
  { where: '/ (system capture gap rows of exactly the gap contract\'s shape)', reason: 'Every value in such a row is a count, a time, a code or a spool file name from a closed form, never evidence, and every verifier refuses one that is not.' }
]

// ── The policy ──────────────────────────────────────────────────────────────

const isPatternEntry = (e: string): boolean => e.startsWith('/') && e.endsWith('/') && e.length > 2

/** The forms one literal mask word is written in where it is still the same
 *  word: its NFC and NFD Unicode forms, each as a URL writes it (percent-encoded
 *  in upper- and lower-case hex, and with `+` for a space) and as a JSON encoder
 *  that escapes every non-ASCII character writes it (`\u6a5f`, either case).
 *  Letter case is not folded: an entry matches in the case it was written. */
function maskWordForms(entry: string): Set<string> {
  const forms = new Set<string>([entry])
  for (const base of new Set([entry, entry.normalize('NFC'), entry.normalize('NFD')])) {
    forms.add(base)
    let encoded: string | null = null
    try { encoded = encodeURIComponent(base) } catch { /* a lone surrogate has no URL form */ }
    if (encoded !== null && encoded !== base) {
      forms.add(encoded)
      forms.add(encoded.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()))
      forms.add(encoded.replaceAll('%20', '+'))
      // Encoded twice, as a URL inside a query value (`next=`, `redirect=`) is.
      const twice = encodeURIComponent(encoded)
      forms.add(twice)
      forms.add(twice.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()))
    }
    if (/[^\x00-\x7f]/.test(base)) {
      const u = (upper: boolean): string => Array.from(base).map((c) => {
        if (c.charCodeAt(0) < 0x80) return c
        let out = ''
        for (let i = 0; i < c.length; i++) {
          const hex = c.charCodeAt(i).toString(16).padStart(4, '0')
          out += `\\u${upper ? hex.toUpperCase() : hex}`
        }
        return out
      }).join('')
      forms.add(u(false))
      forms.add(u(true))
    }
  }
  return forms
}

export function deliveryRedactionPolicy(input: DeliveryRedactionInput): DeliveryRedactionPolicy {
  const clean = (list: readonly unknown[]): Set<string> =>
    new Set(list.filter((v): v is string => typeof v === 'string' && v.length > 0))
  const deny = new Set<string>()
  const words = new Set<string>()
  const patterns = new Map<string, RegExp>()
  input.denylist.forEach((entry, index) => {
    if (typeof entry !== 'string' || entry.length === 0) return
    if (!isPatternEntry(entry)) {
      for (const form of maskWordForms(entry)) deny.add(form)
      for (const form of [entry, entry.normalize('NFC'), entry.normalize('NFD')]) words.add(form)
      return
    }
    if (patterns.has(entry)) return
    try { patterns.set(entry, new RegExp(entry.slice(1, -1))) }
    // The message never holds the entry: it may be the secret itself.
    catch { throw new Error(`denylist entry at index ${index} is not a valid pattern`) }
  })
  const loot = clean(input.lootValues)
  for (const v of deny) loot.delete(v)
  const all: Array<{ rule: 'denylist' | 'loot'; value: string }> = [
    ...[...deny].map((value) => ({ rule: 'denylist' as const, value })),
    ...[...loot].map((value) => ({ rule: 'loot' as const, value }))
  ]
  const shape = (id: SecretShapeId, extraFlags = ''): RegExp => {
    const { pattern } = SECRET_SHAPES[id]
    return new RegExp(pattern.source, pattern.flags + extraFlags)
  }
  const literals = all.map(({ rule, value }) => ({ rule, re: new RegExp(literalAtAnyEscaping(value), 'g') }))
  return {
    literals,
    maskWords: [...words],
    literalIndex: literals.length >= PREFILTER_MIN_LITERALS ? buildLiteralIndex(all.map((a) => a.value)) : null,
    denyPatterns: [...patterns.values()],
    // `d` only where a capture group's position is needed.
    lootShapes: DETECT_AS_LOOT.map(({ shape: id, group }) => ({ re: shape(id, group > 0 ? 'd' : ''), group })),
    tokenShapes: (Object.keys(TOKEN_SHAPE_IDS) as SecretShapeId[]).map((id) => shape(id)),
    headerLine: new RegExp(HEADER_LINE_SOURCE, HEADER_LINE_FLAGS),
    bearer: new RegExp(BEARER_SOURCE, BEARER_FLAGS),
    pemHeader: new RegExp(PEM_HEADER_SOURCE, 'g'),
    pemFooter: new RegExp(PEM_FOOTER_SOURCE, 'g'),
    longRun: new RegExp(LONG_RUN_SOURCE, 'g'),
    assign: new RegExp(ASSIGN_SOURCE, ASSIGN_FLAGS),
    keyed: new RegExp(KEYED_SOURCE, KEYED_FLAGS),
    hexRun: new RegExp(HEX_RUN_SOURCE, HEX_RUN_FLAGS),
    hexKeyword: new RegExp(HEX_KEYWORD_SOURCE, HEX_KEYWORD_FLAGS),
    jwtWhole: shape('jwt_three_segment'),
    pii: piiPatterns(input.pii),
    marker: new RegExp(`^\\[REDACTED:(?:${Object.keys(RULE_IDS).join('|')})\\]$`),
    policyVersion: createHash('sha256').update(builtInRulesDescription(), 'utf8').digest('hex').slice(0, 12)
  }
}

/** The patterns `operatorPiiReplacements` builds for these identifiers; the
 *  engine uses their matches and ignores the replacement strings. */
function piiPatterns(pii: DeliveryRedactionInput['pii']): RegExp[] {
  if (!pii) return []
  const text = (v: unknown): string => (typeof v === 'string' ? v : '')
  // All three members are passed, an absent one as '': that function falls back
  // to the operating system (os.homedir() and the like) for a member that is
  // `undefined`, and this engine must never read the machine it runs on.
  return operatorPiiReplacements({ home: text(pii.home), user: text(pii.user), host: text(pii.host) }).map(([re]) => re)
}

// ── Rules ───────────────────────────────────────────────────────────────────

/** The structural rule on a leaf's NAME. The `x-…` form here is wider than the
 *  one in HEADER_LINE_SOURCE below, on purpose: a name is a whole key and can
 *  hold anything, while inside text the name must end where its characters do. */
const CAPTURED_COOKIE_ARRAYS = { '/cookies': true, '/set_cookies': true }
const URL_QUERY_VALUE = /(?:[?&])([^=&#?]+)=([^&#]*)/g

const HEADER_NAME = /^x-.+-(key|token)$/
const HEADER_EXACT: Readonly<Record<string, 'header' | 'cookie'>> = {
  authorization: 'header', 'proxy-authorization': 'header', cookie: 'cookie', 'set-cookie': 'cookie'
}

/** The header-name rule: the rule id the leaf's name calls for, if any. */
function headerRule(name: string | undefined): 'header' | 'cookie' | null {
  if (name === undefined) return null
  const n = name.toLowerCase()
  if (Object.prototype.hasOwnProperty.call(HEADER_EXACT, n)) return HEADER_EXACT[n]
  return HEADER_NAME.test(n) ? 'header' : null
}

/** The rule id the leaf's name calls for: the header-name rule first, then the
 *  secret-name test. */
function nameRule(name: string | undefined): 'header' | 'cookie' | 'named' | null {
  if (name === undefined) return null
  return headerRule(name) ?? (isSecretName(name) ? 'named' : null)
}

/** A name is secret when its letters and digits, squashed and lower-cased,
 *  contain one of these. `key` is not here: it is too often ordinary data (a
 *  sort key, a primary key, a cache key); `apikey`, `privatekey` and
 *  `accesskey` are. */
const NAME_CONTAINS: Readonly<Record<string, true>> = {
  password: true, passwd: true, passphrase: true, secret: true, credential: true,
  apikey: true, accesskey: true, privatekey: true, sessionid: true, sessid: true
}
/** Or when one word of it is one of these: split at every run of characters
 *  outside [A-Za-z0-9], then at case changes, and lower-cased. `key`, `code`,
 *  `id`, `user` and `hash` are deliberately absent for the same reason. */
const NAME_SEGMENTS: Readonly<Record<string, true>> = {
  pass: true, pwd: true, token: true, jwt: true, auth: true, authorization: true,
  signature: true, sig: true, session: true, sid: true, pin: true, otp: true
}
const NAME_SEPARATORS = /[^A-Za-z0-9]+/
const NAME_CASE_BOUNDARY = /(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/

function isSecretName(name: string): boolean {
  const squashed = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  for (const word of Object.keys(NAME_CONTAINS)) if (squashed.includes(word)) return true
  for (const piece of name.split(NAME_SEPARATORS)) {
    for (const segment of piece.split(NAME_CASE_BOUNDARY)) {
      if (Object.prototype.hasOwnProperty.call(NAME_SEGMENTS, segment.toLowerCase())) return true
    }
  }
  return false
}

/** Root keys of `data` that the name rule does not read, each with its reason.
 *  Only the name rule: the key's text is still scanned by every text rule. */
const NAMED_EXEMPT_ROOT_KEYS: Readonly<Record<string, string>> = {
  session_id: 'The identifier of an AI source\'s session: RedLog groups rows by it and shows it as the row\'s session. It is an identifier, not a credential.'
}

interface Span { start: number; end: number; rule: TextRuleId }

// The patterns of the text rules, as sources: each policy compiles its own
// instances, because a global RegExp carries `lastIndex`.

/** `Name: value` with a header name inside text. The start guard admits a name
 *  where it follows neither a letter, a digit nor a hyphen (so only the first
 *  possible start in a run of [A-Za-z0-9-] is tried, which keeps the scan
 *  linear), or directly after a backslash and `n`, `r` or `t`: the line break
 *  of JSON-escaped text. A backslash is not in the name class, so a start
 *  admitted after an escape reads at most to the next backslash: still
 *  linear. */
const HEADER_LINE_SOURCE = String.raw`(?:(?<![A-Za-z0-9-])|(?<=\\[nrt]))(authorization|proxy-authorization|cookie|set-cookie|x-[A-Za-z0-9-]+-(?:key|token))[ \t]*:[ \t]*`
const HEADER_LINE_FLAGS = 'gi'

/** The characters of a name inside text. */
const NAME_CLASS = String.raw`[A-Za-z0-9_.\-\[\]%]`
/** `name=value`, `name = value` and `name: value` inside text; group 1 is the
 *  name, group 2 the separator. Spaces and tabs before `=`, and then after it,
 *  are part of the separator, as `aws configure` writes its credentials file;
 *  `name= next` is still an empty value, and `==` is a comparison. A name starts where the character before it is not a NAME_CLASS
 *  character (any other character, a backslash included, or the start of the
 *  leaf), or directly after a backslash and `n`, `r` or `t`. Inside a run of
 *  NAME_CLASS the first alternative admits no position, and the second only the
 *  position after an escape, so a run is read from its start and from at most
 *  one more place (the escape's `n`, `r` or `t` is itself a name character, so
 *  after a JSON-escaped line break the run starts at that letter and the real
 *  name one character later). A match whose name is not secret resumes one
 *  character after its start, for that reason. Giving characters back inside
 *  the name finds no separator at once (the next character is a name
 *  character), and the whitespace around `:` is read by the one start that
 *  precedes it. So every character is read a bounded number of times. */
const ASSIGN_SOURCE = String.raw`(?:(?<!${NAME_CLASS})|(?<=\\[nrt]))(${NAME_CLASS}+)(=(?!=)|[ \t]+=(?!=)[ \t]*|[ \t]*:[ \t]*)`
const ASSIGN_FLAGS = 'g'
/** `"name": "value"` at any level of JSON escaping, and with single quotes.
 *  The key is delimited by its quotes, so it holds any character except a
 *  quote, a backslash and a line break (a key that holds the other quote
 *  character is not read: a known limit). The pattern starts AT the opening
 *  quote, with no leading backslash piece (a quantified backslash piece in
 *  front is retried at every backslash of a run). A start is a quote character
 *  and its key run ends at the next quote or backslash, so a character is read
 *  by the nearest quote before it only; the backslashes and the whitespace
 *  after the key are read once and give back one by one against a character
 *  that cannot match. The backslashes before the opening quote are counted by
 *  the caller, only after a match, and a run of backslashes stands before one
 *  quote. */
const KEYED_SOURCE = String.raw`(["'])([^"'\\\r\n]+)(\\*)\1[ \t\r\n]*:[ \t\r\n]*(\\*)(["'])`
const KEYED_FLAGS = 'g'
/** 32 or more hex characters that are neither preceded nor followed by a letter
 *  or digit, or that follow a JSON-escaped line break or tab (`\n`, `\r`,
 *  `\t`: an odd number of backslashes; `\\t` is an escaped backslash and a
 *  letter). The lookbehinds admit one start per run. */
const HEX_RUN_SOURCE = String.raw`(?:(?<![A-Za-z0-9])|(?<=(?<!\\)(?:\\\\)*\\[nrt]))[0-9a-fA-F]{32}[0-9a-fA-F]*(?![A-Za-z0-9])`
const HEX_RUN_FLAGS = 'g'
/** A word that makes a hex run a key. `hash`, `sha`, `md5`, `checksum` and
 *  `digest` are not here: a file hash is evidence. */
const HEX_KEYWORD_SOURCE = String.raw`(?<![A-Za-z])(?:key|apikey|secret|token|password|passwd|pwd|ntlm|nt|hmac|auth|session|signature)(?![A-Za-z])`
const HEX_KEYWORD_FLAGS = 'i'
/** How far before a hex run the keyword is looked for, on the same line. The
 *  keyword is tested on the sliced window, so a keyword that begins exactly at
 *  its first character counts whatever stood before it. */
const HEX_WINDOW = 64
/** `Bearer` and at least 16 token characters; the span is group 1. */
const BEARER_SOURCE = String.raw`(?<![A-Za-z0-9])bearer\s+([A-Za-z0-9_\-.~+/]{16}[A-Za-z0-9_\-.~+/]*=*)`
const BEARER_FLAGS = 'gid'
const PEM_HEADER_SOURCE = '-----BEGIN[A-Z ]*PRIVATE KEY-----'
const PEM_FOOTER_SOURCE = '-----END[A-Z ]*PRIVATE KEY-----'
/** A token of the write side: 16 or more characters of this class, written
 *  `X{16}X*` and not `X{n,}` (see secret-patterns.ts). */
const LONG_RUN_SOURCE = String.raw`[A-Za-z0-9_\-./+=]{16}[A-Za-z0-9_\-./+=]*`

/** The shapes that are issuer tokens (rule `token`). An object, so the module
 *  holds no array. */
const TOKEN_SHAPE_IDS: Readonly<Partial<Record<SecretShapeId, true>>> = {
  github_pat: true, gitlab_pat: true, slack_token: true, npm_token: true,
  huggingface_token: true, prefixed_api_key: true, google_oauth_client_secret: true, jwt_three_segment: true
}

// Shapes of secret-patterns.ts that this engine does not use, and why (S51 point 5):
//   named_secret_assignment  accepts a space as the separator, so the `provided`
//                            of `invalid token provided` would be replaced; the
//                            stricter `named` rule (slice R1b-2) replaces it.
//   der_base64_key           `MII…` base64 is any DER structure, a public
//                            certificate included; the operator's ruling 44 is
//                            that encoded content is not masked for its shape.
//   uri_userinfo_credentials only a fallback for the case where the detector's
//                            URL scan could not be made linear; it was.
//   bearer_token             has no minimum length and would replace the `realm`
//                            of `Bearer realm="…"`; BEARER_SOURCE replaces it.
//   private_key_block        the delivery rule finds the nearest footer by a
//                            forward scan (`privateKeySpans`), which is linear.

/** The rule id for a detector source; undefined for the sources the engine
 *  does not use (`auth_header`: the header-line rule replaces it). */
function detectorRule(kind: CredentialKind): TextRuleId | undefined {
  switch (kind) {
    case 'password_flag': return 'password-flag'
    case 'url_userinfo': return 'userinfo'
    default: return undefined
  }
}

// ── The literal prefilter ───────────────────────────────────────────────────
//
// literalAtAnyEscaping turns every character that JSON does not escape (all but
// `"`, `\`, `/` and the controls below 0x20) into itself, with nothing optional
// beside it, so every match of a literal's regex holds each maximal run of such
// characters as a plain substring. The longest run is the literal's anchor: a
// leaf without it cannot match, and the literal is skipped. A literal whose
// anchor is shorter than K code units cannot be indexed and always runs.

const PREFILTER_MIN_LITERALS = 64
const GRAM = 6
const GRAM_MASK = 0x3fffffff
const GRAM_BASE = 31

const isPlainUnit = (code: number): boolean => code >= 0x20 && code !== 0x22 && code !== 0x5c && code !== 0x2f

/** The first longest run of plain code units. */
function anchorOf(value: string): string {
  let best = ''
  let start = 0
  for (let i = 0; i <= value.length; i++) {
    if (i < value.length && isPlainUnit(value.charCodeAt(i))) continue
    if (i - start > best.length) best = value.slice(start, i)
    start = i + 1
  }
  return best
}

function gramHash(s: string, from: number): number {
  let h = 0
  for (let j = 0; j < GRAM; j++) h = (Math.imul(h, GRAM_BASE) + s.charCodeAt(from + j)) | 0
  return h & GRAM_MASK
}

// Which gram of the anchor a literal is bucketed under matters. Under the first
// gram, literals that start alike (one issuer's tokens, one tool's output lines,
// one hash format) share a bucket, and every place the leaf holds that start
// costs one `startsWith` per member: measured at 5 to 26 times the old loop on
// a 128 KiB leaf and 10,000 literals. So each literal takes the first gram of
// its anchor that has no bucket yet, and when every gram already has one, the
// gram with the smallest bucket. What is left: literals whose every gram is
// shared with many others (one letter repeated, in different lengths) still pile
// into one bucket (500 such literals over a 2,000-character leaf: about a
// quarter slower than the old loop).
//
// Any gram of the anchor is exact. A match holds the whole anchor at some
// position q; the chosen gram, at offset o, then sits at q + o; the scan reaches
// that position, finds the literal in the bucket, and the confirmation at
// (q + o) - o = q succeeds.
function buildLiteralIndex(values: readonly string[]): LiteralIndex {
  const always: number[] = []
  const buckets = new Map<number, number[]>()
  const anchors: string[] = []
  const offsets: number[] = []
  values.forEach((value, position) => {
    const anchor = anchorOf(value)
    anchors.push(anchor)
    if (anchor.length < GRAM) { offsets.push(0); always.push(position); return }
    let offset = 0
    let key = gramHash(anchor, 0)
    let size = buckets.get(key)?.length ?? 0
    for (let o = 1; size > 0 && o + GRAM <= anchor.length; o++) {
      const k = gramHash(anchor, o)
      const n = buckets.get(k)?.length ?? 0
      if (n < size) { offset = o; key = k; size = n }
    }
    offsets.push(offset)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(position)
    else buckets.set(key, [position])
  })
  return { always, buckets, anchors, offsets }
}

/** The positions of the literals that may match `text`, ascending. */
function candidateLiterals(text: string, index: LiteralIndex): number[] {
  if (text.length < GRAM) return [...index.always]
  const found = new Set<number>(index.always)
  // 31^GRAM mod 2^32, to take the oldest code unit out of the rolling hash.
  let drop = 1
  for (let j = 0; j < GRAM; j++) drop = Math.imul(drop, GRAM_BASE)
  let h = 0
  for (let j = 0; j < GRAM; j++) h = (Math.imul(h, GRAM_BASE) + text.charCodeAt(j)) | 0
  for (let i = 0; ; i++) {
    const bucket = index.buckets.get(h & GRAM_MASK)
    if (bucket) {
      for (const position of bucket) {
        if (found.has(position)) continue
        const at = i - index.offsets[position]
        if (at >= 0 && text.startsWith(index.anchors[position], at)) found.add(position)
      }
    }
    if (i + GRAM >= text.length) break
    h = (Math.imul(h, GRAM_BASE) + text.charCodeAt(i + GRAM) - Math.imul(text.charCodeAt(i), drop)) | 0
  }
  return [...found].sort((a, b) => a - b)
}

/** Every match of every literal in the original text, overlapping ones
 *  included. */
function literalSpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  const index = policy.literalIndex
  const list = index ? candidateLiterals(text, index).map((position) => policy.literals[position]) : policy.literals
  for (const lit of list) {
    const re = lit.re
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue }
      out.push({ start: m.index, end: m.index + m[0].length, rule: lit.rule })
      re.lastIndex = m.index + 1
    }
  }
}

/** Time the denylist's patterns may take on one leaf. A sound pattern over a
 *  5 MiB body takes well under this. */
export const DELIVERY_PATTERN_BUDGET_MS = 2000

/** A denylist pattern ran out of time. The delivery stops rather than going
 *  on without it: what it would have masked would leave in the clear. */
export class DenyPatternTimeout extends Error {
  constructor(readonly index: number) {
    // The message never holds the entry: it may be the secret itself.
    super(`denylist pattern ${index + 1} took longer than ${DELIVERY_PATTERN_BUDGET_MS} ms; fix or remove it in Settings, Mask words`)
    this.name = 'DenyPatternTimeout'
  }
}

/** The denylist's pattern entries, as the write side matches them: each run of
 *  16 or more token characters is tested alone, and a match takes the whole
 *  run. The runs are collected once per leaf, and every pattern runs on them
 *  in the bounded worker: the patterns are the operator's, typed into
 *  Settings, and one that backtracks without end would hang the export. */
function denyPatternSpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  if (policy.denyPatterns.length === 0) return
  const re = policy.longRun
  re.lastIndex = 0
  const runs: Array<{ start: number; end: number }> = []
  const tokens: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    runs.push({ start: m.index, end: m.index + m[0].length })
    tokens.push(m[0])
  }
  if (tokens.length === 0) return
  const res = runBounded(
    policy.denyPatterns.map((p) => ({ source: p.source, flags: p.flags, group: 0, each: true })),
    tokens.join('\n'),
    DELIVERY_PATTERN_BUDGET_MS
  )
  if (!res.ok) throw new DenyPatternTimeout(res.stuckAt)
  const hit = new Set<number>()
  for (const found of res.matches) for (const f of found) hit.add(f.index)
  for (const i of [...hit].sort((a, b) => a - b)) out.push({ ...runs[i], rule: 'denylist' })
}

/** `Name: value` inside text. The span is the value; it runs to a line break,
 *  or, when the name is directly preceded by a quote, to the closing quote, or
 *  to the end of the leaf. A JSON-escaped `\r` or `\n` (a run of backslashes,
 *  then `r` or `n`) ends it too: a header value holds no line break, and in an
 *  escaped HTTP message (nuclei's `request`, a HAR string) the next escaped
 *  line is the next header, not this value. The closing quote is decided by
 *  counting backslashes, as for JSON text: with `n` backslashes directly before
 *  the OPENING quote, a same quote character with `c` backslashes directly
 *  before it closes the value when `c % (2n + 2) === n`; any other is part of
 *  the value. The value then ends `n` characters before the closing quote
 *  (those backslashes belong to the quote). One forward pass per value, and the
 *  scan resumes where the value stopped, so the leaf is read once. */
function headerLineSpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  const re = policy.headerLine
  re.lastIndex = 0
  const level = escapeLevels(text)
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const start = m.index + m[0].length
    const before = m.index > 0 ? text[m.index - 1] : ''
    const quote = before === '"' || before === "'" ? before : ''
    let n = 0
    if (quote !== '') for (let i = m.index - 2; i >= 0 && text[i] === '\\'; i--) n++
    // A value in a JSON string with no quote of its own ends at that string's
    // closing quote, or at an escaped line break in it.
    const lv = level(m.index)
    const { end, stop } = quote === '' && lv >= 0 ? valueRange(text, start, '"', lv, lv) : valueRange(text, start, quote, n, lv)
    if (end > start) {
      const name = m[1].toLowerCase()
      out.push({ start, end, rule: name === 'cookie' || name === 'set-cookie' ? 'cookie' : 'header' })
    }
    re.lastIndex = stop
  }
}

/** For positions read in increasing order: the escaping level of the JSON
 *  string a position is in, as the count of backslashes before that string's
 *  opening quote (0 for `"`, 1 for `\"`, 3 for `\\\"`), or -1 when the
 *  position is not in one. A string opens at a quote whose last character
 *  before it (past its backslashes and blanks) is `:` or `[`, and it closes
 *  at a quote with as many backslashes (modulo `2 n + 2`) or at a real line
 *  break. A string opened inside it at a deeper level (`:\"` in a level-0
 *  string) is tracked too, and is left at its own closing quote. Any other
 *  quote is content: an escaped `\"` in a value does not end the string.
 *  Text that is not JSON (a shell line, `-H "Cookie: …"`) is at -1. `openers`
 *  widens the characters that open a string: the hex scan also takes `,` (an
 *  array element). The header and name scans keep `:` and `[`, so a raw
 *  `x,"Cookie: …"` is read as raw text. Each character is read once over all
 *  calls. */
/** How many open strings, from the innermost, a quote is checked against. */
const MAX_OPEN_SEARCH = 8

function escapeLevels(text: string, openers = ':['): (pos: number) => number {
  let i = 0
  let run = 0
  let sig = ''
  // The open strings, innermost last: each one's count of backslashes before
  // its opening quote.
  const open: number[] = []
  return (pos: number): number => {
    for (; i < pos && i < text.length; i++) {
      const c = text[i]
      if (c === '\r' || c === '\n') { open.length = 0; run = 0; sig = ''; continue }
      if (c === '"') {
        const top = open.length > 0 ? open[open.length - 1] : -1
        // The innermost string's closing quote; or a deeper string's opening
        // quote; any other quote (`p\"w` in a level-0 string) is content.
        // A quote that closes an outer string closes the ones opened inside it
        // too (`:\"` in a value read as an opening that never closed).
        let closes = -1
        for (let j = open.length - 1; j >= 0 && j >= open.length - MAX_OPEN_SEARCH; j--) {
          if (run % (2 * open[j] + 2) === open[j]) { closes = j; break }
        }
        if (closes >= 0) open.length = closes
        else if (run > top && sig !== '' && openers.includes(sig)) open.push(run)
        sig = c
        run = 0
        continue
      }
      if (c === '\\') { run++; continue }
      run = 0
      if (c !== ' ' && c !== '\t') sig = c
    }
    return open.length > 0 ? open[open.length - 1] : -1
  }
}

/** Where a value that starts at `start` ends: at its closing quote, a real line
 *  break, or the end of the leaf. With `n` backslashes directly before the
 *  OPENING quote, a `quote` character with `c` backslashes directly before it
 *  closes the value when `c % (2n + 2) === n`; the value then ends `n`
 *  characters before that quote (those backslashes belong to the quote). With
 *  `quote === ''` nothing closes it. With `level >= 0` (the value is in a JSON
 *  string at that level, see escapeLevels) a JSON-escaped line break ends it
 *  too: `r` or `n` after `c` backslashes with `c % (2 level + 2) === level + 1`
 *  (an odd count at level 0), and the value ends before that break's
 *  backslashes. In raw text (`level === -1`) a backslash and `n` are two
 *  characters of the value. `stop` is where the scan ended, and the caller
 *  resumes there. One forward pass, carrying the count of consecutive
 *  backslashes. */
function valueRange(text: string, start: number, quote: string, n: number, level = -1): { end: number; stop: number } {
  const modulus = 2 * n + 2
  const breakModulus = 2 * level + 2
  let stop = start
  let end = -1
  let run = 0
  while (stop < text.length) {
    const c = text[stop]
    if (c === '\r' || c === '\n') break
    if (level >= 0 && (c === 'r' || c === 'n') && run % breakModulus === level + 1) { stop -= level + 1; break }
    if (c === quote && run % modulus === n) { end = Math.max(start, stop - n); break }
    run = c === '\\' ? run + 1 : 0
    stop++
  }
  return { end: end === -1 ? stop : end, stop }
}

/** Whether `v` is exactly a rule id and `]`: what follows `[REDACTED:` in a marker. */
function isRuleIdClose(v: string): boolean {
  return v.endsWith(']') && Object.prototype.hasOwnProperty.call(RULE_IDS, v.slice(0, -1))
}

/** The AWS credentials-file names that take a value after `= `. */
const AWS_INI_NAME = /^aws_(?:secret_access_key|session_token|access_key_id)$/i

/** Where an unquoted `name=value` value stops. */
const UNQUOTED_STOP = /[&;#\s"'<>]/

/** `name=value` and `name: value` where the name is secret (see ASSIGN_SOURCE).
 *  The span is the value; the scan resumes where the value scan stopped, so a
 *  later name is found and no character is read twice. A name that is not
 *  secret resumes right after its separator. */
function assignSpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  const re = policy.assign
  re.lastIndex = 0
  const level = escapeLevels(text)
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const rule = nameRule(m[1])
    if (rule === null) { re.lastIndex = m.index + 1; continue }
    const sep = m[2].trim()
    const vs = m.index + m[0].length
    const before = m.index > 0 ? text[m.index - 1] : ''
    let k = 0
    while (text[vs + k] === '\\') k++
    const q = text[vs + k]
    let start = vs
    let end: number
    let stop: number
    if (sep !== '=' && (before === '"' || before === "'")) {
      // `-H "Name: value"`: the name's own quote closes the value, as for a
      // header line. This comes before the value-quote case, or the closing
      // quote of `"Name:"` would be read as the opening quote of a value.
      let n = 0
      for (let i = m.index - 2; i >= 0 && text[i] === '\\'; i--) n++
      ;({ end, stop } = valueRange(text, vs, before, n, rule !== 'named' ? level(m.index) : -1))
    } else if (q === '"' || q === "'") {
      start = vs + k + 1
      ;({ end, stop } = valueRange(text, start, q, k))
    } else if (sep === '=') {
      // `aws configure set` and hand-edited credentials files write the three
      // AWS keys as `name= value`. Only these names: for any other name a blank
      // after `=` is an empty value (`name= next`).
      let quotedAfterBlank = ''
      let quotedEscapes = 0
      if (m[2] === '=' && AWS_INI_NAME.test(m[1])) {
        let from = vs
        while (text[from] === ' ' || text[from] === '\t') from++
        start = from
        // `name= "value"`: the quoted value, as for `name="value"`, at any
        // escaping level (`name= \"value\"` in JSON text).
        let bs = 0
        while (text[from + bs] === '\\') bs++
        if (from > vs && (text[from + bs] === '"' || text[from + bs] === "'")) { quotedAfterBlank = text[from + bs]; quotedEscapes = bs }
      }
      if (quotedAfterBlank !== '') {
        start += quotedEscapes + 1
        ;({ end, stop } = valueRange(text, start, quotedAfterBlank, quotedEscapes))
      } else {
        stop = start
        while (stop < text.length && !UNQUOTED_STOP.test(text[stop])) stop++
        end = stop
        if (stop < text.length && (text[stop] === '"' || text[stop] === "'")) while (end > start && text[end - 1] === '\\') end--
      }
    } else {
      // A header name read here ends where the header-line rule ends it.
      // In a JSON string the value ends at that string's closing quote; a header
      // name's value also at an escaped line break in it.
      const lv = level(m.index)
      ;({ end, stop } = lv >= 0 ? valueRange(text, vs, '"', lv, rule !== 'named' ? lv : -1) : valueRange(text, vs, '', 0, -1))
    }
    // NAME_CLASS holds `[`, so `word[REDACTED:id]` reads as the name
    // `word[REDACTED`, a colon and the value `id]`: the engine's own marker
    // right after a name character. Only that, exactly, is left alone; any
    // other value after such a name is replaced like any value.
    if (sep === ':' && m[1].endsWith('[REDACTED') && end - start <= MAX_MARKER_LENGTH && isRuleIdClose(text.slice(start, end))) {
      re.lastIndex = stop
      continue
    }
    if (end > start) out.push({ start, end, rule })
    re.lastIndex = stop
  }
}

/** `"name": "value"` where the name is secret (see KEYED_SOURCE). Only a match
 *  whose three quotes stand at one escaping level counts: `k` backslashes
 *  before the opening quote, and as many in groups 3 and 4. The span is the
 *  value's content. A value that is not a string never matches, and what is
 *  inside it is read by the other rules. */
function keyedSpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  const re = policy.keyed
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    let k = 0
    for (let i = m.index - 1; i >= 0 && text[i] === '\\'; i--) k++
    if (m[3].length !== k || m[4].length !== k) { re.lastIndex = m.index + 1; continue }
    const start = m.index + m[0].length
    const rule = nameRule(m[2])
    // A key inside a nested JSON string is still found: resume at the value's quote.
    if (rule === null) { re.lastIndex = start - 1; continue }
    const { end, stop } = valueRange(text, start, m[5], k)
    if (end > start) out.push({ start, end, rule })
    re.lastIndex = stop
  }
}

/** The word a colon directly before a hex run follows, when it names a file
 *  hash: `md5:<hex>` is evidence, not an NT hash. */
/** The key whose string value a hex run opens: `"md5":"` (at any escaping
 *  level) before the run. Read in the 64-character window only. */
/** A path under a well-known root (`/etc/…`, `/home/…`, `C:\Windows\…`), or
 *  any path of at least two segments (`./src/app.js`, `/srv/x/y`). One
 *  segment after a slash (`/Zq7pw`, `./x`, `C:/pw`) is not a path. Read on at
 *  most 256 characters. */
const KNOWN_ROOT_PATH = /^(?:\/(?:etc|usr|home|var|opt|tmp|bin|sbin|lib|lib64|root|srv|proc|sys|dev|mnt|media|run|boot|Users|Library|Applications|System|private|Volumes)(?:[\\/]|$)|[A-Za-z]:[\\/]+(?:Windows|Users|Program Files|ProgramData)(?:[\\/]|$))/i
const SEGMENTED_PATH = /^(?:\.{1,2}[\\/]+|~[\\/]+|\/|[A-Za-z]:[\\/]+)[\w.@+-]+(?:[\\/]+[\w.@+ -]+)+$/
const isPathLike = (s: string): boolean => KNOWN_ROOT_PATH.test(s) || SEGMENTED_PATH.test(s)
/** The text after a hash's colon up to a blank or a quote, at most 256
 *  characters, without the backslashes of an escaped closing quote. */
function pathCandidate(text: string, from: number): string {
  let i = from
  while (i < text.length && i - from < 256 && !/[\s"']/.test(text[i])) i++
  while (i > from && text[i - 1] === '\\') i--
  return text.slice(from, i)
}
const JSON_KEY_BEFORE = /([A-Za-z0-9_.-]+)\\*"[ \t]*:[ \t]*\\*"$/

const HEX_HASH_LABEL = /(?<![A-Za-z0-9])(?:md5|sha\d*|hash|checksum|digest|etag|crc\d*|sum|fingerprint|id)$/i

/** A run of 32 or more hex characters with a key word in the 64 characters
 *  before it on the same line. And a run of exactly 32 (an NT hash's length)
 *  as credential dumps print one: after a colon (`user:<hash>`, `NT:<hash>`),
 *  where a colon after a file-hash label (`md5:`, `sha1:`, `hash:` …) does not
 *  count; and in a cracked-hash line, `<hash>:<cleartext>` with no blank after
 *  the colon, where the run starts its line (after an indent, or a JSON-escaped
 *  line break), follows `$NT$` (John) or follows a colon (`user:<hash>:<plain>`)
 *  and takes the cleartext with it, to the line's end (the JSON string's end,
 *  or an escaped line break, when the line is in one: see valueRange). A
 *  listing such as `<hash>: /path` or `request <hash>: 200 OK` is neither. */
function hexKeySpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  const re = policy.hexRun
  re.lastIndex = 0
  const level = escapeLevels(text, ':[,')
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const start = m.index
    const end = start + m[0].length
    let window = text.slice(Math.max(0, start - HEX_WINDOW), start)
    const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('\r'))
    if (cut !== -1) window = window.slice(cut + 1)
    const escCut = Math.max(window.lastIndexOf('\\n'), window.lastIndexOf('\\r'))
    if (escCut !== -1) window = window.slice(escCut + 2)
    const keyed = policy.hexKeyword.test(window)
    if (m[0].length !== 32) { if (keyed) out.push({ start, end, rule: 'hex-key' }); continue }
    const colonBefore = text[start - 1] === ':' && !HEX_HASH_LABEL.test(window.slice(0, -1))
    const after = text[end + 1]
    const lv = level(start)
    // A JSON string's opening quote starts a line too: `{"cracked":"<hash>:pw"}`,
    // unless the string is the value of a file-hash label (`{"md5":"<hash>:/path"}`).
    const jsonKey = lv >= 0 && text[start - 1] === '"' ? JSON_KEY_BEFORE.exec(window) : null
    // A file-hash label makes `<hash>:<text>` a listing only when the text is
    // a path; any other text is a cleartext and goes (when unsure, mask).
    const listing = (label: string): boolean => HEX_HASH_LABEL.test(label) && isPathLike(pathCandidate(text, end + 1))
    const quoteStart = lv >= 0 && text[start - 1] === '"' && !(jsonKey !== null && listing(jsonKey[1]))
    const lineStart = potLineStart(text, start)
    // After a tab, a file-hash label before it makes the line a listing:
    // `md5<TAB><hash>:/etc/passwd`.
    const tabStart = lineStart === 'tab' && !listing(window.replace(/(?:[ \t]|\\t)+$/, ''))
    const pot = text[end] === ':' && after !== undefined && !/[\s]/.test(after)
      && (colonBefore || window.endsWith('$NT$') || lineStart === 'line' || tabStart || quoteStart)
    if (pot) {
      const { end: plainEnd, stop } = valueRange(text, end + 1, lv >= 0 ? '"' : '', Math.max(lv, 0), lv)
      out.push({ start, end: Math.max(end, plainEnd), rule: 'hex-key' })
      // The cleartext is read once: the scan resumes after it, so a run of
      // `<hash>:<hash>:…` is one span and not one read to the line end each.
      re.lastIndex = Math.max(re.lastIndex, stop)
    } else if (keyed || colonBefore) out.push({ start, end, rule: 'hex-key' })
  }
}

/** Whether only blanks stand between `start` and the start of its line: the
 *  text's start, a real line break, or a JSON-escaped one (`\n`, `\r`), or an
 *  escaped or real tab (a column of a copied table). An escape is an odd
 *  number of backslashes. The blanks before one run are walked once. */
function potLineStart(text: string, start: number): 'line' | 'tab' | null {
  let i = start
  let tab = false
  while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t')) { if (text[i - 1] === '\t') tab = true; i-- }
  if (i === 0 || text[i - 1] === '\n' || text[i - 1] === '\r') return 'line'
  // A real tab, like an escaped one, starts a column.
  if (tab) return 'tab'
  const c = text[i - 1]
  if (c !== 'n' && c !== 'r' && c !== 't') return null
  // An escape: an odd number of backslashes (`\\t` is a backslash and a letter).
  let run = 0
  for (let k = i - 2; k >= 0 && text[k] === '\\'; k--) run++
  if (run % 2 === 0) return null
  return c === 't' ? 'tab' : 'line'
}

/** A JWT that a line break cuts in two: `eyJ`, then base64url segments and
 *  dots, where a line break (real or JSON-escaped, with the next line's
 *  indent) is read through only while the token is still incomplete: before
 *  its second dot, or before its third segment has 10 characters. A token
 *  already whole before a break stops there, so the next line's first word is
 *  never taken. The joined text must be a JWT (`jwt_three_segment`); a token
 *  that needed no break to be one is left to the token rule. Each character is
 *  read by one start: the scan resumes where a candidate stopped. */
const B64URL_DOT = /[A-Za-z0-9_\-.]/
function splitJwtSpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  let from = 0
  for (;;) {
    const start = text.indexOf('eyJ', from)
    if (start === -1) return
    if (start > 0 && B64URL_DOT.test(text[start - 1])) { from = start + 3; continue }
    let i = start
    let joined = ''
    const at: number[] = []
    let dots = 0
    let tail = 0
    let broke = false
    for (;;) {
      const c = text[i]
      if (c !== undefined && B64URL_DOT.test(c)) {
        joined += c
        at.push(i)
        if (c === '.') { dots++; tail = 0 } else if (dots === 2) tail++
        i++
        continue
      }
      if (dots >= 2 && tail >= 10) break
      const br = /^(?:\r?\n|(?:\\+r)?\\+n)[ \t]*(?:>[ \t]*)*/.exec(text.slice(i, i + 64))
      if (br === null || !B64URL_DOT.test(text[i + br[0].length] ?? '')) break
      broke = true
      i += br[0].length
    }
    if (broke) {
      const re = policy.jwtWhole
      re.lastIndex = 0
      const jm = re.exec(joined)
      if (jm !== null && jm.index === 0) out.push({ start, end: at[jm[0].length - 1] + 1, rule: 'token' })
    }
    from = Math.max(i, start + 3)
  }
}

/** A character a URL-encoded run is made of: unreserved, `+`, `%` and the
 *  sub-delimiters a query value keeps. */
const URL_RUN_CHAR = /[A-Za-z0-9._~+*!'()%-]/
const PERCENT_HEX = /%[0-9A-Fa-f]{2}/

/** One percent-decoding pass over `s`, whose units come from `from[k]` to
 *  `to[k]` of the original text. `+` decodes to a space; a `%XX` run decodes
 *  as UTF-8, one well-formed sequence at a time, with hex in either case; a
 *  `%` that starts no well-formed sequence stays as it is. */
function percentDecode(s: string, from: readonly number[], to: readonly number[]): { s: string; from: number[]; to: number[] } {
  let out = ''
  const f: number[] = []
  const t: number[] = []
  const byteAt = (i: number): number => (s[i] === '%' && i + 2 < s.length && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3)) ? parseInt(s.slice(i + 1, i + 3), 16) : -1)
  for (let i = 0; i < s.length;) {
    const b = byteAt(i)
    if (b >= 0) {
      const n = b < 0x80 ? 1 : b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0
      let cp = n === 1 ? b : n === 2 ? b & 0x1f : n === 3 ? b & 0x0f : b & 0x07
      let ok = n > 0
      for (let k = 1; ok && k < n; k++) {
        const c = byteAt(i + 3 * k)
        if (c < 0x80 || c > 0xbf) ok = false
        else cp = (cp << 6) | (c & 0x3f)
      }
      if (ok && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        const ch = String.fromCodePoint(cp)
        for (let u = 0; u < ch.length; u++) { f.push(from[i]); t.push(to[i + 3 * n - 1]) }
        out += ch
        i += 3 * n
        continue
      }
    }
    out += s[i] === '+' ? ' ' : s[i]
    f.push(from[i]); t.push(to[i])
    i++
  }
  return { s: out, from: f, to: t }
}

/** A mask word in a URL-encoded run, in whatever case its percent hex is
 *  written and encoded up to twice (`%e6%A9…`, `%25E6…`): each maximal run of
 *  URL characters that holds a `%XX` is decoded, and decoded again while it
 *  still holds one, and every mask word found in a decoded text replaces the
 *  original characters it came from. Each run is read once per pass. */
function encodedWordSpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  if (policy.maskWords.length === 0 || text.indexOf('%') === -1) return
  for (let i = 0; i < text.length;) {
    if (!URL_RUN_CHAR.test(text[i])) { i++; continue }
    const runStart = i
    while (i < text.length && URL_RUN_CHAR.test(text[i])) i++
    let s = text.slice(runStart, i)
    if (!PERCENT_HEX.test(s)) continue
    let from = Array.from({ length: s.length }, (_, k) => runStart + k)
    let to = from.map((x) => x + 1)
    for (let pass = 0; pass < 2 && PERCENT_HEX.test(s); pass++) {
      ;({ s, from, to } = percentDecode(s, from, to))
      for (const word of policy.maskWords) {
        for (let at = s.indexOf(word); at !== -1; at = s.indexOf(word, at + 1)) out.push({ start: from[at], end: to[at + word.length - 1], rule: 'denylist' })
      }
    }
  }
}

/** The column names of `aws … --output table` whose cells are secret. */
const AWS_TABLE_NAME = /SecretAccessKey|SessionToken|AccessKeyId/g
const AWS_SECRET_COLUMN = /^(?:SecretAccessKey|SessionToken)$/
/** Other columns of the AWS key and session tables: a two-cell row whose
 *  second cell is one of these is a header, not a key and its value. */
const AWS_OTHER_COLUMN = /^(?:AccessKeyId|SecretAccessKey|SessionToken|Status|UserName|CreateDate|Expiration)$/
/** The keys of a key-and-value row whose value goes, whatever its length. */
const AWS_VALUE_KEY = /^(?:SecretAccessKey|SessionToken|AccessKeyId)$/
/** A table's column separators: ASCII and box drawing. */
const isColumnBar = (c: string | undefined): boolean => c === '|' || c === '│' || c === '║' || c === '┃'
/** A rule row: at least one line-drawing character, and only those and blanks.
 *  U+2500–U+257F is the Box Drawing block (single, heavy and double lines). */
const RULE_ROW = /^\s*[|+=\-─-╿][\s|+=\-─-╿]*$/

/** Whether a backslash run of `run` before `r` or `n` is a line break: in a
 *  JSON string at `level`, the break of that level; elsewhere an odd run (a
 *  JSON-escaped `\n`; `\\n` is a backslash and a letter). */
const escapedBreakRun = (run: number, level: number): boolean => (level >= 0 ? run % (2 * level + 2) === level + 1 : run % 2 === 1)
/** Whether a backslash run of `run` before a quote closes the JSON string at
 *  `level`. Outside a JSON string (`level === -1`) a quote is cell text. */
const closingQuoteRun = (run: number, level: number): boolean => level >= 0 && run % (2 * level + 2) === level

/** Where the row that holds `pos` starts: after a real line break, an escaped
 *  one, or (in a JSON string at `level`) the string's opening quote. Each
 *  backslash run is counted once. */
function rowStart(text: string, pos: number, level: number): number {
  let i = pos
  while (i > 0) {
    const c = text[i - 1]
    if (c === '\n' || c === '\r') break
    if (c === '"' || c === 'n' || c === 'r') {
      let run = 0
      for (let k = i - 2; k >= 0 && text[k] === '\\'; k--) run++
      if (c === '"' ? level >= 0 && run % (2 * level + 2) === level : run > 0 && escapedBreakRun(run, level)) break
      i -= 1 + run
      continue
    }
    i--
  }
  return i
}

/** Where the row that starts at `from` ends: before a real line break, an
 *  escaped one, or (in a JSON string at `level`) the string's closing quote
 *  with its backslashes. Backslash runs are stepped over once. */
function rowEnd(text: string, from: number, level: number): number {
  let i = from
  while (i < text.length) {
    const c = text[i]
    if (c === '\n' || c === '\r') return i
    if (c === '"' && closingQuoteRun(0, level)) return i
    if (c === '\\') {
      let j = i
      while (text[j] === '\\') j++
      const run = j - i
      if (text[j] === '"' && closingQuoteRun(run, level)) return i
      if ((text[j] === 'n' || text[j] === 'r') && escapedBreakRun(run, level)) return i
      // The character after the run is escaped (`\"` in a cell): it is cell
      // text, not a quote with no backslash before it.
      i = text[j] === '"' ? j + 1 : j
      continue
    }
    i++
  }
  return i
}

/** The start of the next row after a row that ends at `end`: one line break,
 *  real or escaped, with CRLF counted once. -1 when no row follows (the end of
 *  the text, or the quote that ends a JSON string). */
function nextRowStart(text: string, end: number, level: number): number {
  let i = end
  if (text[i] === '\r') { i++; if (text[i] === '\n') i++; return i }
  if (text[i] === '\n') return i + 1
  if (text[i] !== '\\') return -1
  let j = i
  while (text[j] === '\\') j++
  if (!escapedBreakRun(j - i, level)) return -1
  if (text[j] === 'r') {
    i = j + 1
    let k = i
    while (text[k] === '\\') k++
    if (k > i && text[k] === 'n' && escapedBreakRun(k - i, level)) i = k + 1
    return i
  }
  return text[j] === 'n' ? j + 1 : -1
}

/** The cells of a table row: every stretch between column bars, the empty
 *  ones included so that columns keep their position, trimmed. */
function tableCells(text: string, start: number, end: number): Array<{ start: number; end: number }> {
  const cells: Array<{ start: number; end: number }> = []
  let from = start
  for (let i = start; i <= end; i++) {
    if (i < end && !isColumnBar(text[i])) continue
    let a = from
    let b = i
    while (a < b && (text[a] === ' ' || text[a] === '\t')) a++
    while (b > a && (text[b - 1] === ' ' || text[b - 1] === '\t')) b--
    cells.push({ start: a, end: b })
    from = i + 1
  }
  return cells
}

/** The secret cells of an AWS CLI table (`aws iam create-access-key --output
 *  table`, `aws sts get-session-token --output table`), drawn with `|` or box
 *  characters. In plain text a quote is cell text; in a JSON string (see
 *  escapeLevels) the string's quotes end a row. A header row names the
 *  columns, and the next row that is not a rule holds the values: the cell
 *  under `SecretAccessKey` or `SessionToken` goes. Cells are matched by their
 *  place among the bars, empty cells included; a value row with other borders
 *  is matched by its filled cells and by column when it holds as many filled
 *  cells as the header (both go), and
 *  otherwise by column, every cell going when a named column has none. Blank and rule rows are stepped over; a row with no
 *  bar ends the table. A row of two cells keyed `SecretAccessKey`,
 *  `SessionToken` or `AccessKeyId` is a key and its value: the value goes,
 *  whatever its length, unless it is a column name.
 *  Rows end at real and escaped line breaks, CRLF counted once. Each row is
 *  read as a header once, and as the value row of at most the four rows
 *  before it. */
function awsTableSpans(text: string, out: Span[]): void {
  const re = AWS_TABLE_NAME
  re.lastIndex = 0
  const levelAt = escapeLevels(text)
  let done = -1
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index < done) continue
    const level = levelAt(m.index)
    const start = rowStart(text, m.index, level)
    const end = rowEnd(text, m.index, level)
    done = end
    re.lastIndex = Math.max(re.lastIndex, end)
    const cells = tableCells(text, start, end)
    if (cells.length < 2) continue
    // A cell's own quotes (`"AccessKeyId"`, `\"Note\"`), stripped by hand: a
    // regex with an unanchored backslash run before `"$` reads a long run once
    // per position.
    const unquote = (c: { start: number; end: number }): string => {
      let a = c.start
      let b = c.end
      let k = a
      while (k < b && text[k] === '\\') k++
      if (k < b && text[k] === '"') a = k + 1
      if (b > a && text[b - 1] === '"') {
        b--
        while (b > a && text[b - 1] === '\\') b--
      }
      return text.slice(a, b)
    }
    const named = cells.map((c, k) => (AWS_SECRET_COLUMN.test(unquote(c)) ? k : -1)).filter((k) => k >= 0)
    // A key and its value (`| SecretAccessKey | … |`): the value goes, whatever
    // its length, unless it is another column's name (a two-column header).
    // A secret key's row is still read as a header too: when unsure, mask.
    const filled = cells.filter((c) => c.end > c.start)
    if (filled.length === 2 && AWS_VALUE_KEY.test(unquote(filled[0])) && !AWS_OTHER_COLUMN.test(unquote(filled[1]))) {
      out.push({ ...filled[1], rule: 'named' })
    }
    if (named.length === 0) continue
    let rowEndAt = end
    for (let tries = 0; tries < 4; tries++) {
      const next = nextRowStart(text, rowEndAt, level)
      if (next === -1) break
      rowEndAt = rowEnd(text, next, level)
      const body = text.slice(next, rowEndAt)
      // A blank row or a rule is stepped over (within the four rows); a row
      // with no bar ends the table.
      if (body.trim() === '' || RULE_ROW.test(body)) continue
      const values = tableCells(text, next, rowEndAt)
      if (values.length < 2) break
      // A cell that is a column name is a key (a doc table's next row), not a value.
      const take = (v: { start: number; end: number } | undefined): void => {
        if (v && v.end > v.start && !AWS_OTHER_COLUMN.test(unquote(v))) out.push({ ...v, rule: 'named' })
      }
      if (values.length === cells.length) {
        for (const k of named) take(values[k])
      } else {
        // A row with other borders (`|| a | b ||` over `| v1 | v2 |`): when the
        // header and the row hold as many filled cells, the value is the
        // filled cell at the named cell's place among them, and the cell under
        // the named cell's column goes too (an empty cell can shift the
        // order): when unsure, mask both.
        const headerFilled = cells.filter((c) => c.end > c.start)
        const valueFilled = values.filter((c) => c.end > c.start)
        if (headerFilled.length === valueFilled.length) {
          let p = 0
          let q = 0
          for (const k of named) {
            while (headerFilled[p] !== cells[k]) p++
            take(valueFilled[p])
            const column = cells[k].start - start
            while (q < values.length && values[q].end - next + 1 <= column) q++
            if (q < values.length && values[q].start - next <= column) take(values[q])
          }
        } else {
          // Otherwise the value cell is the one under the header cell's first
          // column. Both lists run left to right, so one pointer walks the
          // value cells once for all the named columns. A named column with no
          // cell under it: every cell of the row goes (when unsure, mask).
          let p = 0
          let missed = false
          for (const k of named) {
            const column = cells[k].start - start
            while (p < values.length && values[p].end - next + 1 <= column) p++
            if (p < values.length && values[p].start - next <= column && values[p].end > values[p].start) take(values[p])
            else missed = true
          }
          if (missed) for (const v of values) take(v)
        }
      }
      break
    }
  }
}

/** The operator's own identifiers, when the policy was given them. */
function piiSpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  for (const re of policy.pii) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue }
      out.push({ start: m.index, end: m.index + m[0].length, rule: 'pii' })
    }
  }
}

/** The write-side detector's `password_flag` and `url_userinfo` sources, mapped
 *  to rule ids. `token_literal` is not asked for: the detector de-duplicates
 *  each token match against every other entry it reported (entries times
 *  tokens, quadratic on a large leaf), and this engine's own token shapes cover
 *  five of its six `TOKEN_SHAPES` while the loot shapes cover the sixth
 *  (`aws_access_key`), with the same spans. An entry with
 *  no span is a credential the detector read in a command segment it could not
 *  find in the original text: its place is unknown, so the whole leaf goes. */
function detectorSpans(text: string, out: Span[]): void {
  for (const use of detectCredentialUse(text, { sources: ['password_flag', 'url_userinfo'] })) {
    const rule = detectorRule(use.kind)
    if (rule === undefined) continue
    if (use.span === undefined) out.push({ start: 0, end: text.length, rule })
    else if (use.span.end > use.span.start) out.push({ start: use.span.start, end: use.span.end, rule })
  }
}

/** Every match of one shape: the whole match (group 0), or capture group
 *  `group`, which is skipped when it did not take part or is empty. */
function shapeSpans(text: string, re: RegExp, group: number, rule: TextRuleId, out: Span[]): void {
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; continue }
    if (group === 0) { out.push({ start: m.index, end: m.index + m[0].length, rule }); continue }
    const range = m.indices?.[group]
    if (m[group] === undefined || !range) continue
    // The backslashes directly before a quote that follows the value belong to
    // that quote (JSON-escaped text), not to the value.
    let end = range[1]
    if (text[end] === '"' || text[end] === "'") while (end > range[0] && text[end - 1] === '\\') end--
    if (end > range[0]) out.push({ start: range[0], end, rule })
  }
}

/** A PEM header to the nearest footer after it; with no footer, to the end of
 *  the leaf, and the scan stops (a truncated key goes whole). The next header is
 *  looked for from the footer's end. Forward scans from `lastIndex` only. */
function privateKeySpans(text: string, policy: DeliveryRedactionPolicy, out: Span[]): void {
  const header = policy.pemHeader
  const footer = policy.pemFooter
  let from = 0
  for (;;) {
    header.lastIndex = from
    const h = header.exec(text)
    if (h === null) return
    footer.lastIndex = h.index + h[0].length
    const f = footer.exec(text)
    if (f === null) { out.push({ start: h.index, end: text.length, rule: 'private-key' }); return }
    from = f.index + f[0].length
    out.push({ start: h.index, end: from, rule: 'private-key' })
  }
}

/** Sort by start; same start by the tie order; same rule, longer first. Two
 *  spans merge when the later starts before the earlier ends (touching spans do
 *  not); a merged span keeps the rule of its first span. */
function mergeSpans(found: Span[]): Span[] {
  found.sort((a, b) => a.start - b.start || TIE_ORDER[a.rule] - TIE_ORDER[b.rule] || b.end - a.end)
  const merged: Span[] = []
  for (const s of found) {
    const last = merged[merged.length - 1]
    if (last && s.start < last.end) last.end = Math.max(last.end, s.end)
    else merged.push({ ...s })
  }
  return merged
}

/** Every text rule on the ORIGINAL text of one leaf. */
function textSpans(text: string, policy: DeliveryRedactionPolicy): Span[] {
  const found: Span[] = []
  literalSpans(text, policy, found)
  denyPatternSpans(text, policy, found)
  headerLineSpans(text, policy, found)
  assignSpans(text, policy, found)
  keyedSpans(text, policy, found)
  detectorSpans(text, found)
  for (const { re, group } of policy.lootShapes) shapeSpans(text, re, group, 'loot', found)
  for (const re of policy.tokenShapes) shapeSpans(text, re, 0, 'token', found)
  privateKeySpans(text, policy, found)
  shapeSpans(text, policy.bearer, 1, 'bearer', found)
  hexKeySpans(text, policy, found)
  splitJwtSpans(text, policy, found)
  encodedWordSpans(text, policy, found)
  awsTableSpans(text, found)
  piiSpans(text, policy, found)
  // A span that is already one marker is not a replacement: a second run would
  // otherwise relabel the first run's output (`Cookie: [REDACTED:denylist]`
  // read as a cookie value). The longest marker is 24 characters, so a longer
  // span is never sliced.
  return mergeSpans(found).filter((s) => s.end - s.start > MAX_MARKER_LENGTH || !policy.marker.test(text.slice(s.start, s.end)))
}


interface LeafResult { text: string; hits: Array<{ rule: RedactionRuleId; count: number }> }

/** The rules applied to one leaf: its new text and what each rule did, or null. */
function scanLeaf(text: string, byName: 'header' | 'cookie' | 'named' | null, policy: DeliveryRedactionPolicy, url = false): LeafResult | null {
  if (byName !== null) {
    // A leaf that is already one marker, of any rule, is left alone.
    if (text.length <= MAX_MARKER_LENGTH && policy.marker.test(text)) return null
    return { text: `[REDACTED:${byName}]`, hits: [{ rule: byName, count: 1 }] }
  }
  const originalSpans = textSpans(text, policy)
  const spans = url ? mergeSpans([...originalSpans, ...encodedQuerySpans(text, policy)]) : originalSpans
  if (spans.length === 0) return null
  let out = ''
  let at = 0
  const counts = new Map<RedactionRuleId, number>()
  for (const s of spans) {
    out += text.slice(at, s.start) + `[REDACTED:${s.rule}]`
    at = s.end
    counts.set(s.rule, (counts.get(s.rule) ?? 0) + 1)
  }
  out += text.slice(at)
  if (out === text) return null
  return { text: out, hits: [...counts].map(([rule, count]) => ({ rule, count })) }
}

/** Scan decoded query values before a HAR reader decodes them. Replace the
 * entire original value when its encoding hid a match from the text rules. */
function encodedQuerySpans(text: string, policy: DeliveryRedactionPolicy): Span[] {
  const queryStart = text.indexOf('?')
  const fragment = text.indexOf('#')
  if (queryStart < 0 || (fragment >= 0 && fragment < queryStart)) return []
  const query = text.slice(queryStart, fragment < 0 ? undefined : fragment)
  const found: Span[] = []
  for (const match of query.matchAll(URL_QUERY_VALUE)) {
    const [, key, value] = match
    if (!value || !/[+%]/.test(key + value)) continue
    const decoded = new URLSearchParams(key + '=' + value).entries().next().value
    if (!decoded) continue
    const hit = scanLeaf(decoded[1], nameRule(decoded[0]), policy)
    if (!hit || hit.hits[0].rule === 'too-deep') continue
    const end = queryStart + match.index + match[0].length
    found.push({ start: end - value.length, end, rule: hit.hits[0].rule })
  }
  return found
}

// ── policyVersion ───────────────────────────────────────────────────────────

/** A normalised description of the BUILT-IN rules, and nothing the operator
 *  supplies. Its hash is `policyVersion`. It covers: the rule ids and the tie
 *  order; the header-name rule (exact names with their rules, and the `x-…`
 *  pattern); the secret-name lists, the case-boundary pattern and the
 *  root-key exemptions; the patterns of the text rules (name assignment, keyed
 *  pairs, hex runs and their key words, the hex window); the three patterns
 *  that `operatorPiiReplacements` builds, from fixed placeholders, so a change
 *  in how it builds them moves the version and none of the operator's values
 *  is hashed; the sources and flags of the loot
 *  and token shapes; the never-rewritten table (its prose and the three
 *  patterns that implement it) and the kind table; the depth bound; the
 *  detector's description. It does not cover the logic of the functions
 *  themselves (how a value ends, how spans merge): a change there is a change
 *  to this file and to its tests, not to this string. */
function builtInRulesDescription(): string {
  const source = (re: RegExp): { source: string; flags: string } => ({ source: re.source, flags: re.flags })
  const table = (id: SecretShapeId): { source: string; flags: string } => source(SECRET_SHAPES[id].pattern)
  return JSON.stringify({
    format: 1,
    ruleIds: Object.keys(RULE_IDS),
    tieOrder: (Object.keys(TIE_ORDER) as TextRuleId[]).sort((a, b) => TIE_ORDER[a] - TIE_ORDER[b]),
    headerName: { exact: HEADER_EXACT, pattern: source(HEADER_NAME) },
    named: {
      contains: Object.keys(NAME_CONTAINS),
      segments: Object.keys(NAME_SEGMENTS),
      separators: source(NAME_SEPARATORS),
      caseBoundary: source(NAME_CASE_BOUNDARY),
      exemptRootKeys: NAMED_EXEMPT_ROOT_KEYS
    },
    neverRewrittenPatterns: { subtreeRootKey: source(SUBTREE_ROOT_KEY), leafRootKey: source(LEAF_ROOT_KEY), refMember: source(REF_MEMBER) },
    patterns: {
      headerLine: { source: HEADER_LINE_SOURCE, flags: HEADER_LINE_FLAGS },
      bearer: { source: BEARER_SOURCE, flags: BEARER_FLAGS },
      pemHeader: { source: PEM_HEADER_SOURCE, flags: 'g' },
      pemFooter: { source: PEM_FOOTER_SOURCE, flags: 'g' },
      longRun: { source: LONG_RUN_SOURCE, flags: 'g' },
      assign: { source: ASSIGN_SOURCE, flags: ASSIGN_FLAGS },
      keyed: { source: KEYED_SOURCE, flags: KEYED_FLAGS },
      hexRun: { source: HEX_RUN_SOURCE, flags: HEX_RUN_FLAGS },
      hexKeyword: { source: HEX_KEYWORD_SOURCE, flags: HEX_KEYWORD_FLAGS },
      unquotedStop: source(UNQUOTED_STOP),
      hexWindow: HEX_WINDOW
    },
    pii: operatorPiiReplacements({ home: 'H', user: 'UUU', host: 'O' }).map(([re]) => source(re)),
    lootShapes: DETECT_AS_LOOT.map(({ shape, group }) => ({ shape, group, ...table(shape) })),
    tokenShapes: (Object.keys(TOKEN_SHAPE_IDS) as SecretShapeId[]).map((shape) => ({ shape, ...table(shape) })),
    neverRewritten: NEVER_REWRITTEN.map((e) => e.where),
    kindSubtreeRootKeys: KIND_SUBTREE_ROOT_KEYS,
    maxWalkDepth: MAX_WALK_DEPTH,
    detector: credentialRulesDescription(),
    // Behaviour that lives in code rather than in a pattern above: each tag
    // changes the policy version when it is added.
    revisions: ['mask-word-forms-2', 'header-escaped-break-2', 'nt-hash-colon-2', 'jwt-line-break-2', 'hex-hash-label:' + HEX_HASH_LABEL.source, 'url-decoded-mask-words-1', 'aws-ini-blank-after-eq-1', 'aws-cli-table-1', 'hex-pot-json-string-1', 'hex-pot-escaped-tab-1', 'escape-level-stack-1', 'escape-level-pop-1', 'hex-pot-json-label-1', 'hex-pot-real-tab-1', 'escape-parity-1', 'aws-ini-quoted-2', 'aws-table-rows-7', 'hex-pot-listing-labels-3']
  })
}

// ── The walk ────────────────────────────────────────────────────────────────

type Container = Record<string, unknown> | unknown[]
const isContainer = (v: unknown): v is Container => v !== null && typeof v === 'object'

/** Which children of one container are never rewritten, and the scope of the
 *  children that are walked. Only the root and a root `*_ref` object have one;
 *  a key name deeper in the tree is ordinary content. */
interface Scope {
  skip(key: string, value: unknown): boolean
  child(key: string, value: unknown): Scope | null
}

const REF_SCOPE: Scope = {
  skip: (key, value) => REF_MEMBER.test(key) && typeof value === 'string',
  child: () => null
}

function rootScope(kindSubtree: readonly string[]): Scope {
  return {
    skip: (key, value) =>
      SUBTREE_ROOT_KEY.test(key) || kindSubtree.includes(key) || (LEAF_ROOT_KEY.test(key) && typeof value === 'string'),
    child: (key, value) => (key.endsWith('_ref') && isContainer(value) && !Array.isArray(value) ? REF_SCOPE : null)
  }
}

interface Collector { replacements: Replacement[]; hits: RedactionHit[] }

const sha256Of = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const pointerSegment = (key: string): string => key.replace(/~/g, '~0').replace(/\//g, '~1')

/** As depth.ts: an own data property, never through a setter, so a key named
 *  `__proto__` stays a key. */
function setOwn(obj: Container, key: string | number, value: unknown): void {
  Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true })
}

function copyOf(node: Container): Container {
  if (Array.isArray(node)) return node.slice()
  const out = Object.create(Object.getPrototypeOf(node) as object | null) as Record<string, unknown>
  for (const k of Object.keys(node)) setOwn(out, k, node[k])
  return out
}

function record(col: Collector, field: string, text: string, hits: LeafResult['hits']): void {
  col.replacements.push({ field, sha256: sha256Of(text) })
  for (const h of hits) col.hits.push({ field, rule: h.rule, count: h.count })
}

/** `node` with every changed leaf replaced; `node` itself when none changed.
 *  `name` is what the container is called (inherited by array elements);
 *  `inArray` says whether the container is itself an array element; `forced`
 *  is the name rule that an ancestor's name already called for, which holds
 *  for every non-empty string leaf below. In an object that is an array
 *  element and has a string member `name`, the member `value` is named by it. */
function visit(
  node: Container, depth: number, name: string | undefined, inArray: boolean,
  ptr: string, scope: Scope | null, policy: DeliveryRedactionPolicy, col: Collector,
  forced: 'header' | 'cookie' | 'named' | null
): Container {
  const isArray = Array.isArray(node)
  const keys = isArray ? null : Object.keys(node)
  const n = keys ? keys.length : (node as unknown[]).length
  const pair = isArray && n === 2 && inArray && typeof (node as unknown[])[0] === 'string'
  let out: Container | null = null
  for (let i = 0; i < n; i++) {
    const key = keys ? keys[i] : String(i)
    const child = (node as Record<string, unknown>)[key]
    if (scope?.skip(key, child)) continue
    const childName = keys
      ? (inArray && key === 'value' && typeof (node as Record<string, unknown>).name === 'string' ? ((node as Record<string, unknown>).name as string) : key)
      : pair && i === 1 ? ((node as unknown[])[0] as string) : name
    const childPtr = `${ptr}/${pointerSegment(key)}`
    // The name rule is tested where a name is introduced, once: an object
    // member, or the second element of a pair. An array element inherits its
    // array's name, which the parent already tested (`forced`).
    const introduced = keys !== null || (pair && i === 1)
    let byName: 'header' | 'cookie' | 'named' | null = null
    if (forced === null && introduced && (typeof child === 'string' ? child.length > 0 : isContainer(child))) {
      byName = inArray && depth === 3 && key === 'value' && Object.hasOwn(CAPTURED_COOKIE_ARRAYS, ptr.slice(0, ptr.lastIndexOf('/')))
        ? 'cookie' : nameRule(childName)
    }
    // At the root of `data` the name rule does not read the listed keys.
    if (byName === 'named' && depth === 1 && keys !== null && Object.prototype.hasOwnProperty.call(NAMED_EXEMPT_ROOT_KEYS, key)) byName = null
    let next: unknown = child
    if (typeof child === 'string') {
      if (child.length === 0) continue
      const res = scanLeaf(child, forced ?? byName, policy, childName === 'url')
      if (res === null) continue
      record(col, childPtr, res.text, res.hits)
      next = res.text
    } else if (isContainer(child)) {
      if (depth + 1 > MAX_WALK_DEPTH) {
        record(col, childPtr, TOO_DEEP_TEXT, [{ rule: 'too-deep', count: 1 }])
        next = TOO_DEEP_TEXT
      } else {
        next = visit(child, depth + 1, childName, isArray, childPtr, scope?.child(key, child) ?? null, policy, col, forced ?? byName)
      }
    } else continue
    if (next === child) continue
    if (out === null) out = copyOf(node)
    setOwn(out, keys ? key : i, next)
  }
  return out ?? node
}

export function redactForDelivery(
  row: { agentType: string; data: Record<string, unknown> },
  policy: DeliveryRedactionPolicy
): RedactionOutcome {
  const kind = row.data.subtype
  const tag = `${row.agentType}:${typeof kind === 'string' ? kind : ''}`
  // Spec 073 FR-039: a key change's fields are left alone only on a row that
  // is exactly a key change; one with another field is masked as any row.
  const keyChange = tag === `system:${KEY_CHANGE_SUBTYPE}`
  // #4: a content-free gap holds no evidence to mask, and a rewritten value
  // would fail its shape in every verifier.
  if (isContentFreeGap(row.agentType, row.data)) return { data: row.data, replacements: [], hits: [] }
  const roots = keyChange && keyChangeShapeProblem(row.data) !== null ? [] : KIND_SUBTREE_ROOT_KEYS[tag] ?? []
  const scope = rootScope(roots)
  const col: Collector = { replacements: [], hits: [] }
  const walked = visit(row.data, 1, undefined, false, '', scope, policy, col, null) as Record<string, unknown>
  if (col.replacements.length === 0) return { data: row.data, replacements: [], hits: [] }
  const data = Object.create(Object.getPrototypeOf(walked) as object | null) as Record<string, unknown>
  for (const k of Object.keys(walked)) if (k !== 'redactions') setOwn(data, k, walked[k])
  return { data, replacements: col.replacements, hits: col.hits }
}
