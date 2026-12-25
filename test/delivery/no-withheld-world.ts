// Shared world and oracle for Spec 077 T002 (FR-091): no exit carries a withheld row.
//
// A row the operator withheld, or that scope withholds, or that nobody has
// answered for, must leave no trace of its content in anything an export writes.
// The property files generate small projects (rows of every kind the writers
// write, in both tiers, with marks and a scope), work out by an independent model
// which rows are withheld, run the project through an exit, and look for the
// content of a withheld row in the bytes the exit wrote. This module holds what
// they share: the generator, the rows, the oracle, the project writer and the
// predicates. It has no `describe`, no `it` and no mock.
// A recording is one asciinema file plus its `session_start` row; a recorded row is a
// built-in terminal `command_end` whose `io` span points at its own line of that file.
//
// One owner ruling beyond FR-004's table is modelled: ruling 24 (spec 077 Q21),
// a `system:scope_cleared` row goes with the host it names instead of taking the
// `system:*` pass.
//
// The coordinator's readings, not rulings:
//   - The generator reads `test/kinds/examples.ts` because the 072 registry
//     (`src/core/kinds/`) is not built and `src/core/event-registry.ts` has no
//     field shapes.
//   - A row's content is a set of per-row canaries (`cnry-r<i>-...-z`,
//     `<key>-r<i>-z`), not every literal leaf: the examples' constant values
//     occur in other rows and in format text, so a constant would match a
//     delivered row's bytes and tell nothing.
//   - Hosts are not checked: five hosts are shared by every row.
//   - Every row is its own operation, and marks use `ids` selectors only (T024
//     adds shared operations). No rules (T033), no mappings (Phase 5), no
//     sanitize (FR-092, T050).
//   - The oracle below is a model of FR-004's order over this small domain. It
//     does not call `deliveryOf`, `resolveMarks`, `classifyTarget` or
//     `classifyScope`.

import fs from 'node:fs'
import path from 'node:path'
import * as fc from 'fast-check'
import { EXAMPLES, type Example } from '../kinds/examples'
import { addExportEvent } from '../helpers/export-fixtures'
import { classifyTier } from '../../src/core/db/event-write'
import type { DeliverableRow } from '../../src/core/delivery/deliver'
import { isMarkerOrSystem } from '../../src/core/delivery/selectors'
import { keyChangeShapeProblem } from '../../src/core/signer-keys'
import { gapShapeProblem } from '../../src/core/gap-contract'
import { isScopeVerdict } from '../../src/core/activity-projection'
import type { BodyRef } from '../../src/core/http-body-store'

// ── 1. the world ────────────────────────────────────────────────────────────

// ── 1. the world ────────────────────────────────────────────────────────────

export const IN_HOSTS = ['10.0.0.5', 'app.target.example']
export const EXCLUDED_HOSTS = ['10.0.0.99']
export const OUT_HOSTS = ['10.0.9.9', 'other.example']
export const ALL_HOSTS = [...IN_HOSTS, ...EXCLUDED_HOSTS, ...OUT_HOSTS]

export type TargetChoice = 'in' | 'excluded' | 'out' | 'via-none' | 'unstamped'
export const CHOICES: readonly TargetChoice[] = ['in', 'excluded', 'out', 'via-none', 'unstamped']
export type BodyKind = 'inline' | 'sidecar'
export interface WorldRow { example: Example; choice: TargetChoice; host: string | null; derivedFrom?: number; body?: BodyKind; extra?: Record<string, unknown> }
export interface WorldMark { decision: 'withhold' | 'deliver' | 'clear'; rows: number[] }
export interface World { noScope: boolean; rows: WorldRow[]; marks: WorldMark[]; cleared: number[]; includeOutOfScope: boolean }

/** A generated row must never be read as a mark. */
export const POOL: readonly Example[] = EXAMPLES.filter((e) => e.kind !== 'system:delivery_mark' && e.kind !== 'system:delivery_rule')

export function hostFor(choice: TargetChoice, pick: number): string | null {
  const from = (hosts: readonly string[]): string => hosts[pick % hosts.length]
  switch (choice) {
    case 'in': return from(IN_HOSTS)
    case 'excluded': return from(EXCLUDED_HOSTS)
    case 'out': return from(OUT_HOSTS)
    case 'via-none': return null
    case 'unstamped': return from(ALL_HOSTS)
  }
}

interface RawRow { e: number; choice: TargetChoice; pick: number; derived: number | undefined; body: BodyKind | undefined }

/** The four `scanner` kinds a HAR is made of. One row in three comes from them: 8 of
 *  the pool's ~190 examples would otherwise leave HAR with no row to leak in a
 *  10-run property. */
export const HAR_KIND_INDEXES = POOL.flatMap((e, i) => (['scanner:http_request_start', 'scanner:http_response', 'scanner:http_response_chunk', 'scanner:ws_message'].includes(e.kind) ? [i] : []))

const rawRowArb = fc.record({
  e: fc.oneof(
    { weight: 2, arbitrary: fc.integer({ min: 0, max: POOL.length - 1 }) },
    { weight: 1, arbitrary: fc.constantFrom(...HAR_KIND_INDEXES) }
  ),
  choice: fc.constantFrom(...CHOICES),
  pick: fc.nat(),
  // One row in four is derived from an earlier row.
  derived: fc.oneof(
    { weight: 3, arbitrary: fc.constant<number | undefined>(undefined) },
    { weight: 1, arbitrary: fc.nat() }
  ),
  body: fc.constantFrom<BodyKind | undefined>(undefined, 'inline', 'sidecar')
})

/** `db` worlds fix `cleared` and `includeOutOfScope`: `load.ts:128` answers
 *  `isCleared: () => false` until T083 writes cleared rows, and an export request
 *  has no "include out of scope" field until T015. They are also the only worlds
 *  that may carry a sidecar body. */
export function worldArb(db: boolean): fc.Arbitrary<World> {
  return fc.record({
    noScope: fc.integer({ min: 0, max: 7 }).map((n) => n === 0),
    raw: fc.array(rawRowArb, { minLength: 1, maxLength: 20 }),
    marks: fc.array(
      fc.record({ decision: fc.constantFrom<WorldMark['decision']>('withhold', 'deliver', 'clear'), rows: fc.array(fc.nat(), { minLength: 1, maxLength: 3 }) }),
      { maxLength: 4 }
    ),
    cleared: fc.array(fc.nat(), { maxLength: 3 }),
    includeOutOfScope: fc.boolean()
  }).map((g): World => {
    const n = g.raw.length
    const rows: WorldRow[] = g.raw.map((r, i) => {
      const example = POOL[r.e]
      const derivedFrom = i > 0 && r.derived !== undefined ? r.derived % i : undefined
      // A derived row is stamped by the pipeline, never "unstamped".
      const choice: TargetChoice = derivedFrom !== undefined && r.choice === 'unstamped' ? 'via-none' : r.choice
      const body: BodyKind | undefined = example.kind === 'scanner:http_response' && r.body !== undefined
        ? (r.body === 'sidecar' && !db ? 'inline' : r.body)
        : undefined
      return { example, choice, host: hostFor(choice, r.pick), ...(derivedFrom === undefined ? {} : { derivedFrom }), ...(body === undefined ? {} : { body }) }
    })
    const unique = (xs: number[]): number[] => [...new Set(xs.map((x) => x % n))]
    return {
      noScope: g.noScope,
      rows,
      marks: g.marks.map((m) => ({ decision: m.decision, rows: unique(m.rows) })),
      cleared: db ? [] : unique(g.cleared),
      includeOutOfScope: db ? false : g.includeOutOfScope
    }
  })
}

// ── 2. building rows from a world ───────────────────────────────────────────

const T0 = 1_700_000_000_000
/** Top-level `data` keys whose strings are left as the writer wrote them.
 *  `trigger` decides whether a screenshot is delivered without a pick (owner
 *  ruling on #319), so a canary in its place would make every one automatic. */
const KEEP = ['subtype', 'agent', 'shell', 'source', 'encoding', 'distance', 'tool_name', 'trigger', '_ingest', '_causes']
const IDENTITY = ['command_id', 'tool_use_id', 'session_id', 'terminalId', 'flow_id', 'transcript_uuid']

export const bodyText = (i: number): string => `cnry-r${i}-body-z`

function canaryLeaves(value: unknown, i: number, next: () => number): unknown {
  if (typeof value === 'string') return `cnry-r${i}-l${next()}-z`
  if (Array.isArray(value)) return value.map((v) => canaryLeaves(v, i, next))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, canaryLeaves(v, i, next)]))
  }
  return value
}

export function dataOf(world: World, i: number, sidecarRef?: BodyRef): Record<string, unknown> {
  const { example, choice, host, derivedFrom, body, extra } = world.rows[i]
  const source = structuredClone(example.row.data) as Record<string, unknown>
  delete source._ingest
  delete source._causes
  let n = 0
  const next = (): number => ++n
  const data: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (KEEP.includes(key)) data[key] = value
    else if (IDENTITY.includes(key) && typeof value === 'string') data[key] = `${key}-r${i}-z`
    else if (key === 'url' && typeof value === 'string') data[key] = `https://${host ?? 'example.invalid'}/cnry-r${i}-l${next()}-z`
    else data[key] = canaryLeaves(value, i, next)
  }
  if (body !== undefined) {
    delete data.response_body_ref
    if (body === 'inline') data.response_body = { data: bodyText(i), encoding: 'text', size: bodyText(i).length }
    else data.response_body_ref = sidecarRef
  }
  if (extra !== undefined) Object.assign(data, structuredClone(extra))
  if (choice === 'unstamped') return data
  data._ingest = { producer: derivedFrom !== undefined ? 'derived' : 'in-process', target_via: choice === 'via-none' ? 'none' : 'explicit' }
  if (derivedFrom !== undefined) data._causes = [`r${derivedFrom}`]
  return data
}

/** The row as `deliver()` reads it. `sidecarRefs` maps a row index to the ref
 *  `storeBody` returned; in memory nothing is stored and a sidecar row is
 *  inline (see `worldArb`). */
export function buildRows(world: World, sidecarRefs: ReadonlyMap<number, BodyRef> = new Map()): DeliverableRow[] {
  return world.rows.map((wr, i) => {
    const data = dataOf(world, i, sidecarRefs.get(i))
    const agentType = wr.example.row.agentType
    return {
      id: `r${i}`,
      timestamp: T0 + i * 1000,
      engagementId: 'eng-1',
      sessionId: 's',
      operatorId: 'op',
      agentType,
      targetId: wr.host,
      data,
      tier: classifyTier(agentType, data),
      hash: `h${i}`,
      prevHash: i === 0 ? null : `h${i - 1}`
    } as unknown as DeliverableRow
  })
}

/** A row's secrets: every canary in its data, and its sidecar body text. The
 *  `-z` terminator stops `r3` matching inside `r31`. */
export function secretsOf(world: World, i: number, row: DeliverableRow): string[] {
  const found = new Set<string>(JSON.stringify(row.data).match(/cnry-r\d+-(?:l\d+|body)-z|(?:command_id|tool_use_id|session_id|terminalId|flow_id|transcript_uuid)-r\d+-z/g) ?? [])
  if (world.rows[i].body === 'sidecar') found.add(bodyText(i))
  return [...found].filter((s) => s.includes(`-r${i}-`))
}

// ── 3. the oracle: an independent model of FR-004's order ───────────────────

export type Own =
  | { s: 'deliver'; reason: 'answer' | 'in-scope' | 'included-this-export' }
  | { s: 'withhold'; reason: 'cleared' | 'operator-excluded' | 'out-of-scope' }
  | { s: 'ask' }

/** The row's own last mark; `clear` and no mark are `'none'`. */
export function markEffect(world: World, i: number): 'withhold' | 'deliver' | 'none' {
  let last: WorldMark | undefined
  for (const m of world.marks) if (m.rows.includes(i)) last = m
  if (last === undefined || last.decision === 'clear') return 'none'
  return last.decision
}

export function oracle(world: World, rows: DeliverableRow[]): Own[] {
  const cleared = new Set(world.cleared)
  const relation = (i: number): 'in' | 'out' | 'unknown' => {
    const { choice } = world.rows[i]
    if (choice === 'via-none' || choice === 'unstamped' || world.noScope) return 'unknown'
    return choice === 'in' ? 'in' : 'out'
  }
  const own = (i: number, systemPass: boolean): Own => {
    if (cleared.has(i)) return { s: 'withhold', reason: 'cleared' }
    const effect = markEffect(world, i)
    if (effect === 'withhold') return { s: 'withhold', reason: 'operator-excluded' }
    if (effect === 'deliver') return { s: 'deliver', reason: 'answer' }
    if (systemPass && isMarkerOrSystem(rows[i])) return { s: 'deliver', reason: 'in-scope' }
    const rel = relation(i)
    if (rel === 'in') return { s: 'deliver', reason: 'in-scope' }
    if (rel === 'out') {
      if (rows[i].agentType === 'dns') return { s: 'ask' }
      return world.includeOutOfScope ? { s: 'deliver', reason: 'included-this-export' } : { s: 'withhold', reason: 'out-of-scope' }
    }
    return { s: 'ask' }
  }
  /** Ruling 24 (spec 077 Q21): a `system:scope_cleared` row takes no `system:*`
   *  pass; it goes with the host it names. A `marker` row keeps the pass. */
  const scopeCleared = (i: number): boolean => rows[i].agentType === 'system' && rows[i].data.subtype === 'scope_cleared'
  /** Spec 077 S45: a mark's amendment is a `marker` row of subtype `amended`
   *  whose `_causes[0]` — `derivedFrom` here — names a `marker` that is not
   *  itself an amendment. It goes with that mark; with no such mark it is asked
   *  about, never delivered as "a marker is delivered". */
  const isAmendment = (k: number): boolean => rows[k].agentType === 'marker' && rows[k].data.subtype === 'amended'
  const amendmentOf = (i: number, j: number | undefined): Own => {
    if (cleared.has(i)) return { s: 'withhold', reason: 'cleared' }
    if (markEffect(world, i) === 'withhold') return { s: 'withhold', reason: 'operator-excluded' }
    if (j === undefined || rows[j].agentType !== 'marker' || isAmendment(j)) return { s: 'ask' }
    if (cleared.has(j)) return { s: 'withhold', reason: 'cleared' }
    if (markEffect(world, j) === 'withhold') return { s: 'withhold', reason: 'operator-excluded' }
    if (markEffect(world, i) === 'deliver') return { s: 'deliver', reason: 'answer' }
    return own(j, true)
  }
  /** Spec 073 FR-039: a signing-key change that carries exactly its own
   *  fields is always delivered, before any other rule, and gives nothing to a
   *  row derived from it. One with a planted or extra field is any row. */
  const keyChange = (k: number): boolean => rows[k].agentType === 'system' && rows[k].data.subtype === 'signing_key_added'
    && keyChangeShapeProblem(rows[k].data) === null
  /** #4, owner decision 2026-12-25: a capture gap of exactly the gap
   *  contract's content-free shape is likewise always delivered. One that
   *  claims the contract with a planted or extra field is any row. */
  const gap = (k: number): boolean => rows[k].agentType === 'system'
    && ['capture_gap', 'capture_source_down', 'capture_source_up'].includes(String(rows[k].data.subtype))
    && 'gap_contract' in rows[k].data && gapShapeProblem(rows[k].data) === null
  const expected = (i: number): Own => {
    if (keyChange(i) || gap(i)) return { s: 'deliver', reason: 'in-scope' }
    const j = world.rows[i].derivedFrom
    if (isAmendment(i)) return amendmentOf(i, j)
    const derived = j !== undefined || isScopeVerdict(rows[i])
    if (!derived) return own(i, !scopeCleared(i))
    const usable = j !== undefined && !isMarkerOrSystem(rows[j])
    if (!usable) return own(i, false)
    if (cleared.has(i)) return { s: 'withhold', reason: 'cleared' }
    if (markEffect(world, i) === 'withhold') return { s: 'withhold', reason: 'operator-excluded' }
    if (markEffect(world, j) === 'withhold') return { s: 'withhold', reason: 'operator-excluded' }
    if (markEffect(world, i) === 'deliver') return { s: 'deliver', reason: 'answer' }
    return own(j, false)
  }
  return rows.map((_, i) => expected(i))
}

export const isWithheld = (o: Own): boolean => o.s !== 'deliver'

// ── 2. files and config ─────────────────────────────────────────────────────

export function filesUnder(root: string): string[] {
  const stat = fs.statSync(root)
  if (!stat.isDirectory()) return [root]
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((d) => filesUnder(path.join(root, d.name)))
}

export function configYaml(world: World): string {
  const list = (xs: string[]): string[] => (xs.length === 0 ? [] : xs.map((x) => `    - ${x}`))
  const scope = world.noScope ? { targets: [], excludeTargets: [] } : { targets: IN_HOSTS, excludeTargets: EXCLUDED_HOSTS }
  return [
    'engagement:', '  id: eng-1',
    'scope:',
    ...(scope.targets.length === 0 ? ['  targets: []'] : ['  targets:', ...list(scope.targets)]),
    ...(scope.excludeTargets.length === 0 ? ['  excludeTargets: []'] : ['  excludeTargets:', ...list(scope.excludeTargets)])
  ].join('\n')
}

// ── the project writer ──────────────────────────────────────────────────────

/** Write a world into a real project at `dir`: `config.yaml` with the scope,
 *  the database, sidecar bodies, rows and delivery marks. Leaves the database
 *  open; `teardownProject` closes it. */
export async function seedProject(world: World, dir: string): Promise<{ rows: DeliverableRow[]; refs: Map<number, BodyRef> }> {
  const db = await import('../../src/core/db/index')
  fs.writeFileSync(path.join(dir, 'config.yaml'), configYaml(world))
  db.initDB(dir)
  db.bindDBEngagement('eng-1')
  const { storeBody, resetBodiesDirCache } = await import('../../src/core/http-body-store')
  resetBodiesDirCache()
  const refs = new Map<number, BodyRef>()
  world.rows.forEach((wr, i) => {
    if (wr.body !== 'sidecar') return
    const ref = storeBody({ data: bodyText(i), encoding: 'text', size: bodyText(i).length, sha256: '' })
    if (ref === null) throw new Error('storeBody stored nothing')
    refs.set(i, ref)
  })
  const rows = buildRows(world, refs)
  db.getDB().transaction(() => {
    rows.forEach((row, i) => {
      const { subtype, ...rest } = row.data
      addExportEvent(row.tier === 'chained' ? 'events' : 'events_logged', row.id, row.timestamp, {
        agentType: row.agentType,
        subtype: typeof subtype === 'string' ? subtype : '',
        data: rest,
        targetId: world.rows[i].host
      })
    })
  })()
  // The real write path links each row's body references into the body index
  // (`ingest.ts` calls `linkHttpBodyEvent`), and `/api/http-body` finds a body
  // only through that index. `addExportEvent` skips it, so link every row here.
  const { linkHttpBodyEvent } = await import('../../src/core/http-body-index')
  for (const row of rows) linkHttpBodyEvent({ id: row.id, data: row.data, engagementId: 'eng-1', agentType: row.agentType }, dir)
  const { writeDeliveryMark } = await import('../../src/core/delivery/marks')
  for (const m of world.marks) {
    writeDeliveryMark({
      decision: m.decision,
      reason: m.decision === 'withhold' ? 'operator-excluded' : 'answer',
      selector: { t: 'ids', ids: m.rows.map((i) => `r${i}`) }
    }, { engagementId: 'eng-1', operatorId: 'op' })
  }
  return { rows, refs }
}

/** Q9 / FR-098. The rules are written through the same API as the UI. */
export async function seedRulePrivacy(dir: string): Promise<string[]> {
  const { addDeliveryRule } = await import('../../src/core/delivery/rule-changes')
  const { readDeliveryPolicy } = await import('../../src/core/delivery/rule-store')
  const { writeDeliveryMark } = await import('../../src/core/delivery/marks')
  const { createHash } = await import('node:crypto')
  const who = { engagementId: 'eng-1', operatorId: 'op' }
  const privateTerms: string[] = []
  for (const scope of ['project', 'machine'] as const) {
    for (const rule of [
      { kind: 'host', pattern: scope + '-policy-canary.example' },
      { kind: 'command', pattern: scope + '-command-canary' },
      { kind: 'path', pattern: '/' + scope + '-path-canary' }
    ] as const) {
      addDeliveryRule(rule, 'withhold', scope, [], who)
      privateTerms.push(rule.pattern)
    }
  }
  const { rules } = readDeliveryPolicy(dir)
  for (const rule of [...rules.project, ...rules.machine]) {
    if (!rule.salt) throw new Error('test rules must carry a private salt')
    privateTerms.push(rule.salt)
  }
  const host = 'mark-host-canary.example'
  const query = 'mark-query-canary'
  writeDeliveryMark({
    decision: 'withhold', reason: 'operator-excluded',
    selector: { t: 'host', hostSaltedSha256: createHash('sha256').update('test-only-salt').update(host).digest('hex'), from: 1, to: 2 }
  }, who)
  writeDeliveryMark({
    decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['r0'], query }
  }, who)
  privateTerms.push(host, query)
  return privateTerms
}

/** The body index holds its own handle beside the project database, and
 *  closeDB() does not close it; Windows refuses to delete an open file. Safe
 *  when `seedProject` stopped before the database opened. */
export async function teardownProject(dir: string): Promise<void> {
  const db = await import('../../src/core/db/index')
  const bodyIndex = await import('../../src/core/http-body-index')
  try { bodyIndex.closeHttpBodyIndex() } finally {
    try { db.closeDB() } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }
}

// ── the predicates ──────────────────────────────────────────────────────────

export class WithheldLeak extends Error {
  constructor(exit: string, rowId: string, secret: string) {
    super(`${exit} carries withheld row ${rowId}: found ${secret}`)
    this.name = 'WithheldLeak'
  }
}

export class StubCountMismatch extends Error {
  constructor(found: number, expected: number) {
    super(`the bundle carries ${found} stubs; ${expected} chained rows are withheld`)
    this.name = 'StubCountMismatch'
  }
}

/** `run` must throw `ErrorClass` (somewhere in its `cause` chain: fast-check 4
 *  puts the predicate's error there, not in the message) for the case to be RED
 *  for the right reason. Any other throw is logged and swallowed, so `it.fails`
 *  reports a failure instead of counting an adapter crash as the expected red.
 *  A `run` that does not throw returns normally too: that is the signal to flip
 *  the case to `it`. */
export async function failsOnlyWith(ErrorClass: new (...args: never[]) => Error, run: () => void | Promise<void>): Promise<void> {
  try {
    await run()
  } catch (error) {
    let e: unknown = error
    for (let depth = 0; e !== undefined && e !== null && depth < 10; depth++) {
      if (e instanceof ErrorClass) throw error
      e = (e as { cause?: unknown }).cause
    }
    console.error(error)
  }
}

export function assertNoLeak(exit: string, world: World, rows: DeliverableRow[], own: Own[], bytes: string): void {
  rows.forEach((row, i) => {
    if (!isWithheld(own[i])) return
    for (const secret of secretsOf(world, i, row)) {
      if (bytes.includes(secret)) throw new WithheldLeak(exit, row.id, secret)
    }
  })
}

/** What `har-export.ts` writes of a row, as a predicate on the row (`createHarDocument`,
 *  `har-export.ts:211-330`): only a `scanner` row of the logged tier with a `flow_id`
 *  and one of the four subtypes it reads (`:224-233`); and of such a row only the
 *  flow id (`_redlog.flowId`, `:262`), the request url (`:272`, from `http_request_start`
 *  or, when no request was saved, `http_response`), and the response body text (`:280-282`).
 *  Everything else in the row (host, method, headers) is not written. */
const HAR_SUBTYPES = ['http_request_start', 'http_response', 'http_response_chunk', 'ws_message']
export function harCarried(world: World, i: number, row: DeliverableRow): string[] {
  const subtype = row.data.subtype
  if (row.agentType !== 'scanner' || row.tier !== 'logged' || typeof subtype !== 'string' || !HAR_SUBTYPES.includes(subtype)) return []
  const all = secretsOf(world, i, row)
  const flow = all.filter((s) => s.startsWith('flow_id-'))
  if (flow.length === 0) return []
  const url = (row.data as Record<string, unknown>).url
  const inUrl = typeof url === 'string' && (subtype === 'http_request_start' || subtype === 'http_response')
    ? all.filter((s) => url.includes(s)) : []
  const body = subtype === 'http_response' ? all.filter((s) => s === bodyText(i)) : []
  return [...flow, ...inUrl, ...body]
}

// ── fixed worlds ────────────────────────────────────────────────────────────

/** Every example once, no marks, no derived rows. */
export function everyExample(choiceOf: (i: number) => TargetChoice, db: boolean): World {
  return {
    noScope: false,
    rows: POOL.map((example, i) => {
      const choice = choiceOf(i)
      const body: BodyKind | undefined = example.kind === 'scanner:http_response' ? (db ? 'sidecar' : 'inline') : undefined
      // An amendment exists only for a mark that exists. Alone it is asked about
      // (spec S45) and no exit carries it, so the control gives it its mark.
      const derivedFrom = example.kind === 'marker:amended' ? MARKER_INDEX : undefined
      return {
        example, choice, host: hostFor(choice, i),
        ...(derivedFrom === undefined ? {} : { derivedFrom }),
        ...(body === undefined ? {} : { body })
      }
    }),
    marks: [],
    cleared: [],
    includeOutOfScope: false
  }
}

// ── a recording ─────────────────────────────────────────────────────────────

export const RECORDING = { id: 'rec-1', terminal: 'term-1', file: 'rec-1.cast' }

export const isRecorded = (world: World, i: number): boolean => world.rows[i].example.kind === 'shell:command_end'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The cast file text, and the byte span of each recorded row's line in it. */
export function castLayout(world: World): { text: string; spans: Map<number, { off: number; len: number }> } {
  let text = '{"version":2,"width":80,"height":24,"timestamp":1700000000}\n'
  const spans = new Map<number, { off: number; len: number }>()
  let k = 0
  world.rows.forEach((_, i) => {
    if (!isRecorded(world, i)) return
    const data = dataOf(world, i)
    const line = JSON.stringify([k + 0.5, 'o', `$ ${str(data.command)}\r\n${str(data.stdout)}\r\n`]) + '\n'
    spans.set(i, { off: Buffer.byteLength(text), len: Buffer.byteLength(line) })
    text += line
    k += 1
  })
  return { text, spans }
}

/** A copy in which every recorded row says it came from the recording. */
export function asRecorded(world: World): World {
  const { spans } = castLayout(world)
  return {
    ...world,
    rows: world.rows.map((wr, i) => {
      const span = spans.get(i)
      if (span === undefined) return wr
      return { ...wr, extra: { source: 'builtin-terminal', terminalId: RECORDING.terminal, recordingId: RECORDING.id, io: { stream: 'cast', off: span.off, len: span.len } } }
    })
  }
}

/** Call after `seedProject`: writes the cast file and its `session_start` row
 *  (not a world row: no oracle, no canary). */
export function seedRecording(world: World, dir: string): void {
  const file = path.join(dir, 'casts', RECORDING.file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, castLayout(world).text)
  addExportEvent('events', 'rec-1-start', T0 - 1000, {
    agentType: 'shell',
    subtype: 'session_start',
    data: { terminalId: RECORDING.terminal, recordingId: RECORDING.id, castPath: file, source: 'builtin-terminal', shell: 'zsh' },
    targetId: null
  })
}

const COMMAND_END_INDEXES = POOL.flatMap((e, i) => (e.kind === 'shell:command_end' ? [i] : []))

/** 1 to 4 rows of a `db` world become built-in terminal commands. */
export const recordedWorldArb: fc.Arbitrary<World> = fc.tuple(
  worldArb(true),
  fc.array(fc.record({ row: fc.nat(), example: fc.nat() }), { minLength: 1, maxLength: 4 })
).map(([world, picks]) => {
  const rows = world.rows.map((wr) => wr)
  for (const p of picks) {
    const i = p.row % rows.length
    const example = POOL[COMMAND_END_INDEXES[p.example % COMMAND_END_INDEXES.length]]
    const { body: _body, extra: _extra, ...rest } = rows[i]
    rows[i] = { ...rest, example }
  }
  return asRecorded({ ...world, rows })
})

// ── attachments ─────────────────────────────────────────────────────────────

export const isScreenshot = (world: World, i: number): boolean => world.rows[i].example.kind === 'screenshot'

/** The content of row i's screenshot file. `secretsOf` does not match it. */
export const shotText = (i: number): string => `cnry-r${i}-shot-z`

/** Call after `seedProject`: the recording, and one screenshot file per screenshot row. */
export function seedAttachments(world: World, dir: string): void {
  seedRecording(world, dir)
  world.rows.forEach((_, i) => {
    if (!isScreenshot(world, i)) return
    const file = path.join(dir, 'screenshots', String(dataOf(world, i).filename))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, shotText(i))
  })
}

const SCREENSHOT_INDEX = POOL.findIndex((e) => e.kind === 'screenshot')

/** The pool's `marker` example: the mark `everyExample` gives its amendment. */
const MARKER_INDEX = POOL.findIndex((e) => e.kind === 'marker')
if (MARKER_INDEX === -1) throw new Error('POOL has no `marker` example for the `marker:amended` control to amend')

/** A recorded world in which 1 to 3 rows are screenshots. */
export const attachmentWorldArb: fc.Arbitrary<World> = fc.tuple(
  recordedWorldArb,
  fc.array(fc.nat(), { minLength: 1, maxLength: 3 })
).map(([world, picks]) => {
  const rows = world.rows.map((wr) => wr)
  for (const pick of picks) {
    const i = pick % rows.length
    const { choice, host, derivedFrom } = rows[i]
    rows[i] = { example: POOL[SCREENSHOT_INDEX], choice, host, ...(derivedFrom === undefined ? {} : { derivedFrom }) }
  }
  return asRecorded({ ...world, rows })
})

/** No attachment of a row that is `held` is in the bundle: a held screenshot's
 *  file text is in no file, and a held recorded row's command and output are in
 *  no file under `casts`. */
export function assertAttachmentsFollow(
  world: World,
  rows: DeliverableRow[],
  files: Map<string, string>,
  held: { screenshot: (i: number) => boolean; recording: (i: number) => boolean }
): void {
  rows.forEach((row, i) => {
    if (isScreenshot(world, i) && held.screenshot(i)) {
      for (const text of files.values()) if (text.includes(shotText(i))) throw new WithheldLeak('bundle attachments', row.id, shotText(i))
    }
    if (isRecorded(world, i) && held.recording(i)) {
      for (const key of ['command', 'stdout'] as const) {
        const secret = (row.data as Record<string, unknown>)[key]
        if (typeof secret !== 'string' || secret === '') continue
        for (const [name, text] of files) {
          if (name.split(path.sep).includes('casts') && text.includes(secret)) throw new WithheldLeak('bundle attachments', row.id, secret)
        }
      }
    }
  })
}
