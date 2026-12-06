// The delivery masking engine (Spec 077 FR-050 to FR-052, revision S46, slice R1).
//
// One pure function walks every string of a delivered row's `data`, at any
// depth, and replaces what the policy names with `[REDACTED:<rule id>]`. It
// reads no database and keeps no state between calls. Nothing calls it yet: its
// caller is deliver() in slice R2.
//
// Rules in this slice: operator denylist literals, loot values, and the
// header-name rule. A leaf's name is its key; an array element inherits the
// array's name; in a `[name, value]` pair (an array of two whose first element
// is a string, itself an array element) the value is named by the first
// element; in a `{ name, value }` object that is an array element, `value` is
// named by the text of `name`. Once a leaf or container has a name the
// header-name rule matches, the whole subtree under it is replaced, whatever
// its shape; inside it no other rule applies.
//
// A rule is a function of a leaf's text and name (`headerRule`,
// `literalSpans`), and the walk (`visit`) does not know which
// rules exist, so a later rule is one more branch in `scanLeaf`.
//
// Left out on purpose, with the slice that brings them: `unredactable[]` and
// `policyVersion` (FR-050) come with attachments and the full rule set. They are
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
import { literalAtAnyEscaping } from '../operator-pii'

export type RedactionRuleId = 'denylist' | 'loot' | 'header' | 'cookie' | 'too-deep'

/** What the caller knows. Literal values only in this slice. A denylist entry
 *  written `/…/` is a regex entry in today's write-time rules; here it is the
 *  literal text it is, and the caller that builds this input decides what to
 *  pass. */
export interface DeliveryRedactionInput {
  denylist: readonly string[]
  lootValues: readonly string[]
}

interface CompiledLiteral {
  rule: 'denylist' | 'loot'
  /** Compiled once from literalAtAnyEscaping, flag `g`; literalSpans resets
   *  `lastIndex` before each scan. */
  re: RegExp
}

/** Built once per delivery by deliveryRedactionPolicy(); opaque to callers. */
export interface DeliveryRedactionPolicy {
  /** In no particular order: every match of every literal is collected and
   *  merged, so the order literals are tried in cannot change the result. */
  readonly literals: readonly CompiledLiteral[]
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
  'system:delivery_mark': ['selector']
}

/** The leaves that are never rewritten, one entry per rule, each with its reason. */
export const NEVER_REWRITTEN: ReadonlyArray<{ where: string; reason: string }> = [
  { where: '/_ingest, /_raw, /_clock_anomaly, /_source_time_rejected (subtree)', reason: 'The receiver writes these four keys itself, and rewriting them would break the stamp and raw-sidecar checks that read them.' },
  { where: '/_causes (subtree)', reason: 'It holds links to other rows, and a rewritten link points at nothing.' },
  { where: '/subtype (leaf)', reason: 'It is the kind of the row, and a rewritten kind makes the row unreadable to everything that routes on it.' },
  { where: '/markerId (leaf)', reason: 'It links an amendment to its mark, and a rewritten id detaches the amendment.' },
  { where: '/redactions (subtree)', reason: 'These are write-time positions and are never scanned; they are dropped from a row that had anything else replaced.' },
  { where: '/<name>_ref/file, /<name>_ref/sha256, /<name>_ref/encoding (leaves)', reason: 'They point at a stored body and carry its checksum, and a rewritten pointer or checksum fails the verifier; other members of the object are scanned.' },
  { where: '/selector (subtree, system:delivery_mark rows only)', reason: 'It names the rows a mark covers by id, and rewriting it changes what the mark covers.' }
]

// ── The policy ──────────────────────────────────────────────────────────────

export function deliveryRedactionPolicy(input: DeliveryRedactionInput): DeliveryRedactionPolicy {
  const clean = (list: readonly unknown[]): Set<string> =>
    new Set(list.filter((v): v is string => typeof v === 'string' && v.length > 0))
  const deny = clean(input.denylist)
  const loot = clean(input.lootValues)
  for (const v of deny) loot.delete(v)
  const all: Array<{ rule: 'denylist' | 'loot'; value: string }> = [
    ...[...deny].map((value) => ({ rule: 'denylist' as const, value })),
    ...[...loot].map((value) => ({ rule: 'loot' as const, value }))
  ]
  return { literals: all.map(({ rule, value }) => ({ rule, re: new RegExp(literalAtAnyEscaping(value), 'g') })) }
}

// ── Rules ───────────────────────────────────────────────────────────────────

const HEADER_NAME = /^x-.+-(key|token)$/

/** The header-name rule: the rule id the leaf's name calls for, if any. */
function headerRule(name: string | undefined): 'header' | 'cookie' | null {
  if (name === undefined) return null
  const n = name.toLowerCase()
  if (n === 'cookie' || n === 'set-cookie') return 'cookie'
  if (n === 'authorization' || n === 'proxy-authorization' || HEADER_NAME.test(n)) return 'header'
  return null
}

interface Span { start: number; end: number; rule: 'denylist' | 'loot' }

/** Every match of every literal in the original text, overlapping ones
 *  included, merged into spans. A merged span takes the rule of the match that
 *  starts first (same start: denylist). */
function literalSpans(text: string, policy: DeliveryRedactionPolicy): Span[] {
  const found: Span[] = []
  for (const lit of policy.literals) {
    const re = lit.re
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue }
      found.push({ start: m.index, end: m.index + m[0].length, rule: lit.rule })
      re.lastIndex = m.index + 1
    }
  }
  found.sort((a, b) => a.start - b.start || (a.rule === b.rule ? 0 : a.rule === 'denylist' ? -1 : 1) || b.end - a.end)
  const merged: Span[] = []
  for (const s of found) {
    const last = merged[merged.length - 1]
    if (last && s.start < last.end) last.end = Math.max(last.end, s.end)
    else merged.push({ ...s })
  }
  return merged
}

interface LeafResult { text: string; hits: Array<{ rule: RedactionRuleId; count: number }> }

/** The rules applied to one leaf: its new text and what each rule did, or null. */
function scanLeaf(text: string, byName: 'header' | 'cookie' | null, policy: DeliveryRedactionPolicy): LeafResult | null {
  if (byName !== null) {
    const replacement = `[REDACTED:${byName}]`
    return text === replacement ? null : { text: replacement, hits: [{ rule: byName, count: 1 }] }
  }
  if (policy.literals.length === 0) return null
  const spans = literalSpans(text, policy)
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
  return { text: out, hits: [...counts].map(([rule, count]) => ({ rule, count })) }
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
 *  is the header rule that an ancestor's name already called for, which holds
 *  for every non-empty string leaf below. In an object that is an array
 *  element and has a string member `name`, the member `value` is named by it. */
function visit(
  node: Container, depth: number, name: string | undefined, inArray: boolean,
  ptr: string, scope: Scope | null, policy: DeliveryRedactionPolicy, col: Collector,
  forced: 'header' | 'cookie' | null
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
    let next: unknown = child
    if (typeof child === 'string') {
      if (child.length === 0) continue
      const res = scanLeaf(child, forced ?? headerRule(childName), policy)
      if (res === null) continue
      record(col, childPtr, res.text, res.hits)
      next = res.text
    } else if (isContainer(child)) {
      if (depth + 1 > MAX_WALK_DEPTH) {
        record(col, childPtr, TOO_DEEP_TEXT, [{ rule: 'too-deep', count: 1 }])
        next = TOO_DEEP_TEXT
      } else {
        next = visit(child, depth + 1, childName, isArray, childPtr, scope?.child(key, child) ?? null, policy, col, forced ?? headerRule(childName))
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
  const scope = rootScope(KIND_SUBTREE_ROOT_KEYS[`${row.agentType}:${typeof kind === 'string' ? kind : ''}`] ?? [])
  const col: Collector = { replacements: [], hits: [] }
  const walked = visit(row.data, 1, undefined, false, '', scope, policy, col, null) as Record<string, unknown>
  if (col.replacements.length === 0) return { data: row.data, replacements: [], hits: [] }
  const data = Object.create(Object.getPrototypeOf(walked) as object | null) as Record<string, unknown>
  for (const k of Object.keys(walked)) if (k !== 'redactions') setOwn(data, k, walked[k])
  return { data, replacements: col.replacements, hits: col.hits }
}
