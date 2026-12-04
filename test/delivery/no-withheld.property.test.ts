// Spec 077 T002, slice A — no exit carries a withheld row (FR-091).
//
// A row the operator withheld, or that scope withholds, or that nobody has
// answered for, must leave no trace of its content in anything an export writes.
// This file generates small projects (rows of every kind the writers write, in
// both tiers, with marks and a scope), works out by an independent model which
// rows are withheld, runs the project through an exit, and looks for the content
// of a withheld row in the bytes the exit wrote.
//
// Phase 1 subset: the in-memory `deliver()` and the five file formats (`json`,
// `ndjson`, `timeline`, `har`, `bundle`) through the app's own IPC path.
//
// RED today, each an `it.fails` that names the task which turns it:
//   - T014: the five formats do not go through `deliver()` yet, so each one
//     carries withheld rows.
//   - T041: a bundle writes no stub for a withheld chained row yet.
//
// Not in this file yet, coming in slice B of T002: the six API exits (T016), and
// attachments following their rows (T043: the part #988 made true, and the rest).
//
// One owner ruling beyond FR-004's table is modelled: ruling 24 (spec 077 Q21),
// a `system:scope_cleared` row goes with the host it names instead of taking the
// `system:*` pass.
//
// The coordinator's readings, not rulings:
//   - The generator reads `test/kinds/examples.ts` because the 072 registry
//     (`src/core/kinds/`) is not built and `src/core/event-registry.ts` has no
//     field shapes.
//   - A row's content is a set of per-row canaries (`cnry-r<i>-…-z`,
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
//
// SC-001 asks for 10,000 cases per exit. This file runs 300 in memory and 10 per
// DB exit while those exits are RED.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { requires } from '../helpers/requires'
import { EXAMPLES, type Example } from '../kinds/examples'
import { addExportEvent } from '../helpers/export-fixtures'
import { classifyTier } from '../../src/core/db/event-write'
import { deliver, type DeliverableRow, type DeliveryItem, type DeliverySummary } from '../../src/core/delivery/deliver'
import { isMarkerOrSystem, type ParsedMark } from '../../src/core/delivery/selectors'
import { isScopeVerdict } from '../../src/core/activity-projection'
import type { BodyRef } from '../../src/core/http-body-store'

// data-export.ts imports `dialog` and `shell`; nothing here opens either.
vi.mock('electron', () => ({ shell: { showItemInFolder: vi.fn() }, dialog: {} }))

const sqlite = requires('better-sqlite3')

// ── 1. the world ────────────────────────────────────────────────────────────

const IN_HOSTS = ['10.0.0.5', 'app.target.example']
const EXCLUDED_HOSTS = ['10.0.0.99']
const OUT_HOSTS = ['10.0.9.9', 'other.example']
const ALL_HOSTS = [...IN_HOSTS, ...EXCLUDED_HOSTS, ...OUT_HOSTS]

type TargetChoice = 'in' | 'excluded' | 'out' | 'via-none' | 'unstamped'
const CHOICES: readonly TargetChoice[] = ['in', 'excluded', 'out', 'via-none', 'unstamped']
type BodyKind = 'inline' | 'sidecar'
interface WorldRow { example: Example; choice: TargetChoice; host: string | null; derivedFrom?: number; body?: BodyKind }
interface WorldMark { decision: 'withhold' | 'deliver' | 'clear'; rows: number[] }
interface World { noScope: boolean; rows: WorldRow[]; marks: WorldMark[]; cleared: number[]; includeOutOfScope: boolean }

/** A generated row must never be read as a mark. */
const POOL: readonly Example[] = EXAMPLES.filter((e) => e.kind !== 'system:delivery_mark')

function hostFor(choice: TargetChoice, pick: number): string | null {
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
const HAR_KIND_INDEXES = POOL.flatMap((e, i) => (['scanner:http_request_start', 'scanner:http_response', 'scanner:http_response_chunk', 'scanner:ws_message'].includes(e.kind) ? [i] : []))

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
function worldArb(db: boolean): fc.Arbitrary<World> {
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
/** Top-level `data` keys whose strings are left as the writer wrote them. */
const KEEP = ['subtype', 'agent', 'shell', 'source', 'encoding', 'distance', 'tool_name', '_ingest', '_causes']
const IDENTITY = ['command_id', 'tool_use_id', 'session_id', 'terminalId', 'flow_id', 'transcript_uuid']

const bodyText = (i: number): string => `cnry-r${i}-body-z`

function canaryLeaves(value: unknown, i: number, next: () => number): unknown {
  if (typeof value === 'string') return `cnry-r${i}-l${next()}-z`
  if (Array.isArray(value)) return value.map((v) => canaryLeaves(v, i, next))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, canaryLeaves(v, i, next)]))
  }
  return value
}

function dataOf(world: World, i: number, sidecarRef?: BodyRef): Record<string, unknown> {
  const { example, choice, host, derivedFrom, body } = world.rows[i]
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
  if (choice === 'unstamped') return data
  data._ingest = { producer: derivedFrom !== undefined ? 'derived' : 'in-process', target_via: choice === 'via-none' ? 'none' : 'explicit' }
  if (derivedFrom !== undefined) data._causes = [`r${derivedFrom}`]
  return data
}

/** The row as `deliver()` reads it. `sidecarRefs` maps a row index to the ref
 *  `storeBody` returned; in memory nothing is stored and a sidecar row is
 *  inline (see `worldArb`). */
function buildRows(world: World, sidecarRefs: ReadonlyMap<number, BodyRef> = new Map()): DeliverableRow[] {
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
function secretsOf(world: World, i: number, row: DeliverableRow): string[] {
  const found = new Set<string>(JSON.stringify(row.data).match(/cnry-r\d+-(?:l\d+|body)-z|(?:command_id|tool_use_id|session_id|terminalId|flow_id|transcript_uuid)-r\d+-z/g) ?? [])
  if (world.rows[i].body === 'sidecar') found.add(bodyText(i))
  return [...found].filter((s) => s.includes(`-r${i}-`))
}

// ── 3. the oracle: an independent model of FR-004's order ───────────────────

type Own =
  | { s: 'deliver'; reason: 'answer' | 'in-scope' | 'included-this-export' }
  | { s: 'withhold'; reason: 'cleared' | 'operator-excluded' | 'out-of-scope' }
  | { s: 'ask' }

interface Expected { rows: DeliverableRow[]; own: Own[] }

function oracle(world: World, rows: DeliverableRow[]): Own[] {
  const cleared = new Set(world.cleared)
  const markEffect = (i: number): 'withhold' | 'deliver' | 'none' => {
    let last: WorldMark | undefined
    for (const m of world.marks) if (m.rows.includes(i)) last = m
    if (last === undefined || last.decision === 'clear') return 'none'
    return last.decision
  }
  const relation = (i: number): 'in' | 'out' | 'unknown' => {
    const { choice } = world.rows[i]
    if (choice === 'via-none' || choice === 'unstamped' || world.noScope) return 'unknown'
    return choice === 'in' ? 'in' : 'out'
  }
  const own = (i: number, systemPass: boolean): Own => {
    if (cleared.has(i)) return { s: 'withhold', reason: 'cleared' }
    const effect = markEffect(i)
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
  const expected = (i: number): Own => {
    const j = world.rows[i].derivedFrom
    const derived = j !== undefined || isScopeVerdict(rows[i])
    if (!derived) return own(i, !scopeCleared(i))
    const usable = j !== undefined && !isMarkerOrSystem(rows[j])
    if (!usable) return own(i, false)
    if (cleared.has(i)) return { s: 'withhold', reason: 'cleared' }
    if (markEffect(i) === 'withhold') return { s: 'withhold', reason: 'operator-excluded' }
    if (markEffect(j) === 'withhold') return { s: 'withhold', reason: 'operator-excluded' }
    if (markEffect(i) === 'deliver') return { s: 'deliver', reason: 'answer' }
    return own(j, false)
  }
  return rows.map((_, i) => expected(i))
}

const isWithheld = (o: Own): boolean => o.s !== 'deliver'

type Shape =
  | { kind: 'row'; id: string; reason: string }
  | { kind: 'stub'; id: string; withheld: string }
interface Summary {
  delivered: number
  withheld: { operatorExcluded: number; outOfScope: number; unanswered: number; cleared: number }
  includedOutOfScope: number
  tiers: Record<'chained' | 'logged', { delivered: number; withheld: { operatorExcluded: number; outOfScope: number; unanswered: number; cleared: number } }>
}

const zeroWithheld = (): Summary['withheld'] => ({ operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 })

/** What `deliver()` should yield, in the shape `observed` reduces its yield to. */
function expectedStream(rows: DeliverableRow[], own: Own[]): { items: Shape[]; summary: Summary } {
  const items: Shape[] = []
  const tiers = { chained: { delivered: 0, withheld: zeroWithheld() }, logged: { delivered: 0, withheld: zeroWithheld() } }
  let included = 0
  rows.forEach((row, i) => {
    const o = own[i]
    if (o.s === 'deliver') {
      tiers[row.tier].delivered += 1
      if (o.reason === 'included-this-export') included += 1
      items.push({ kind: 'row', id: row.id, reason: o.reason })
      return
    }
    const withheld = o.s === 'ask' ? 'unanswered' : o.reason
    const key = withheld === 'operator-excluded' ? 'operatorExcluded' : withheld === 'out-of-scope' ? 'outOfScope' : withheld === 'unanswered' ? 'unanswered' : 'cleared'
    tiers[row.tier].withheld[key] += 1
    if (row.tier === 'chained') items.push({ kind: 'stub', id: row.id, withheld })
  })
  const sum = (key: keyof Summary['withheld']): number => tiers.chained.withheld[key] + tiers.logged.withheld[key]
  return {
    items,
    summary: {
      delivered: tiers.chained.delivered + tiers.logged.delivered,
      withheld: { operatorExcluded: sum('operatorExcluded'), outOfScope: sum('outOfScope'), unanswered: sum('unanswered'), cleared: sum('cleared') },
      includedOutOfScope: included,
      tiers
    }
  }
}

// ── 4a. exit: deliver() in memory ───────────────────────────────────────────

function runDeliver(world: World, rows: DeliverableRow[]): DeliveryItem<DeliverableRow>[] {
  const cleared = new Set(world.cleared.map((i) => `r${i}`))
  const marks: ParsedMark[] = world.marks.map((m, k) => ({
    understood: true,
    mark: {
      order: k,
      decision: m.decision,
      reason: m.decision === 'withhold' ? 'operator-excluded' : 'answer',
      selector: { t: 'ids', ids: m.rows.map((i) => `r${i}`) }
    }
  }))
  return [...deliver({
    rows,
    snapshot: rows,
    marks,
    scope: world.noScope ? { targets: [], excludeTargets: [] } : { targets: IN_HOSTS, excludeTargets: EXCLUDED_HOSTS },
    includeOutOfScope: world.includeOutOfScope,
    isCleared: (id) => cleared.has(id),
    replacementsOf: () => ({})
  })]
}

function observed(items: DeliveryItem<DeliverableRow>[]): { items: Shape[]; summary: Summary } {
  const shapes: Shape[] = []
  let summary: DeliverySummary | undefined
  for (const item of items) {
    if (item.kind === 'row') shapes.push({ kind: 'row', id: item.row.id, reason: item.reason })
    else if (item.kind === 'stub') shapes.push({ kind: 'stub', id: item.id, withheld: item.withheld })
    else summary = item
  }
  if (summary === undefined) throw new Error('deliver() yielded no summary')
  return {
    items: shapes,
    summary: { delivered: summary.delivered, withheld: summary.withheld, includedOutOfScope: summary.includedOutOfScope, tiers: summary.tiers }
  }
}

const streamBytes = (items: DeliveryItem<DeliverableRow>[]): string => items.map((i) => JSON.stringify(i)).join('\n')

// ── 4b. exits: the five formats through the app's IPC path ──────────────────

type Format = 'json' | 'ndjson' | 'timeline' | 'har' | 'bundle'
const FORMATS: readonly Format[] = ['json', 'ndjson', 'timeline', 'har', 'bundle']

interface ExitResult { bytes: string; files: Map<string, string>; planScope: { targets: string[]; excludeTargets: string[] } }

function filesUnder(root: string): string[] {
  const stat = fs.statSync(root)
  if (!stat.isDirectory()) return [root]
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((d) => filesUnder(path.join(root, d.name)))
}

function configYaml(world: World): string {
  const list = (xs: string[]): string[] => (xs.length === 0 ? [] : xs.map((x) => `    - ${x}`))
  const scope = world.noScope ? { targets: [], excludeTargets: [] } : { targets: IN_HOSTS, excludeTargets: EXCLUDED_HOSTS }
  return [
    'engagement:', '  id: eng-1',
    'scope:',
    ...(scope.targets.length === 0 ? ['  targets: []'] : ['  targets:', ...list(scope.targets)]),
    ...(scope.excludeTargets.length === 0 ? ['  excludeTargets: []'] : ['  excludeTargets:', ...list(scope.excludeTargets)])
  ].join('\n')
}

/** One project, one export, torn down in every path. */
async function exportBytes(world: World, format: Format): Promise<ExitResult> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-no-withheld-'))
  let dbOpen = false
  const db = await import('../../src/core/db/index')
  const bodyIndex = await import('../../src/core/http-body-index')
  try {
    fs.writeFileSync(path.join(dir, 'config.yaml'), configYaml(world))
    db.initDB(dir)
    dbOpen = true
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
    const { writeDeliveryMark } = await import('../../src/core/delivery/marks')
    for (const m of world.marks) {
      writeDeliveryMark({
        decision: m.decision,
        reason: m.decision === 'withhold' ? 'operator-excluded' : 'answer',
        selector: { t: 'ids', ids: m.rows.map((i) => `r${i}`) }
      }, { engagementId: 'eng-1', operatorId: 'op' })
    }

    const { registerDataExportIpc } = await import('../../src/main/ipc/data-export')
    const { ExportPlanRegistry } = await import('../../src/core/export-plan')
    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
    registerDataExportIpc(
      { handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, fn) } as never,
      { getActiveProject: () => ({ id: 'eng-1', path: dir }) } as never,
      { planRegistry: new ExportPlanRegistry() }
    )
    const resolved = await handlers.get('data:resolveExportPlan')!({}, { format, subset: { kind: 'all' } }) as
      { ok: boolean; error?: string; plan?: { id: string; scopeSnapshot: { targets: string[]; excludeTargets: string[] } } }
    if (!resolved.ok || !resolved.plan) throw new Error(`${format}: the plan was not resolved: ${resolved.error}`)
    const done = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id }) as { ok: boolean; error?: string; artifactPath?: string }
    if (!done.ok || !done.artifactPath) throw new Error(`${format}: the export failed: ${done.error}`)

    const paths = filesUnder(done.artifactPath)
    if (format !== 'bundle' && fs.existsSync(`${done.artifactPath}.manifest.json`)) paths.push(`${done.artifactPath}.manifest.json`)
    const files = new Map<string, string>()
    for (const p of paths) files.set(path.relative(dir, p), fs.readFileSync(p).toString('latin1'))
    return {
      bytes: [...files.values()].join('\n'),
      files,
      planScope: { targets: [...resolved.plan.scopeSnapshot.targets], excludeTargets: [...resolved.plan.scopeSnapshot.excludeTargets] }
    }
  } finally {
    // The body index holds its own handle beside the project database, and
    // closeDB() does not close it; Windows refuses to delete an open file.
    try { bodyIndex.closeHttpBodyIndex() } finally {
      try { if (dbOpen) db.closeDB() } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    }
  }
}

// ── the predicates ──────────────────────────────────────────────────────────

class WithheldLeak extends Error {
  constructor(exit: string, rowId: string, secret: string) {
    super(`${exit} carries withheld row ${rowId}: found ${secret}`)
    this.name = 'WithheldLeak'
  }
}

class StubCountMismatch extends Error {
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
async function failsOnlyWith(ErrorClass: new (...args: never[]) => Error, run: () => void | Promise<void>): Promise<void> {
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

function assertNoLeak(exit: string, world: World, rows: DeliverableRow[], own: Own[], bytes: string): void {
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
function harCarried(world: World, i: number, row: DeliverableRow): string[] {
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

/** What a format carries of a row. `json`, `ndjson` and `timeline` write the row's
 *  `data` and so its `response_body_ref` pointer, and never read the body store
 *  (`export-events-file.ts` has no body or `_ref` handling), so a sidecar body's text is in
 *  the bundle's `http-bodies/` and in HAR's `content.text`, and in no events file. */
function carriedBy(format: Format, world: World, i: number, row: DeliverableRow): string[] {
  if (format === 'har') return harCarried(world, i, row)
  const all = secretsOf(world, i, row)
  return format === 'bundle' ? all : all.filter((s) => s !== bodyText(i))
}

function stubCount(files: Map<string, string>): number {
  let count = 0
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return }
    if (v === null || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (typeof o.id === 'string' && typeof o.withheld === 'string' && !('data' in o)) count += 1
    Object.values(o).forEach(walk)
  }
  for (const [name, text] of files) {
    if (name.endsWith('.ndjson') || name.endsWith('.jsonl')) {
      for (const line of text.split('\n')) { try { walk(JSON.parse(line)) } catch { /* not a record */ } }
    } else if (name.endsWith('.json')) {
      try { walk(JSON.parse(text)) } catch { /* not JSON */ }
    }
  }
  return count
}

// ── fixed worlds ────────────────────────────────────────────────────────────

/** Every example once, no marks, no derived rows. */
function everyExample(choiceOf: (i: number) => TargetChoice, db: boolean): World {
  return {
    noScope: false,
    rows: POOL.map((example, i) => {
      const choice = choiceOf(i)
      const body: BodyKind | undefined = example.kind === 'scanner:http_response' ? (db ? 'sidecar' : 'inline') : undefined
      return { example, choice, host: hostFor(choice, i), ...(body === undefined ? {} : { body }) }
    }),
    marks: [],
    cleared: [],
    includeOutOfScope: false
  }
}

// ── cases ───────────────────────────────────────────────────────────────────

function compare(world: World): void {
  const rows = buildRows(world)
  const want = expectedStream(rows, oracle(world, rows))
  const got = observed(runDeliver(world, rows))
  expect(got.items).toEqual(want.items)
  expect(got.summary).toEqual(want.summary)
  // T009: `ask` is counted as `unanswered`, and as nothing else.
  expect(got.summary.withheld.unanswered).toBe(oracle(world, rows).filter((o) => o.s === 'ask').length)
}

describe('deliver() against the oracle (Spec 077 T002, T009)', () => {
  it('deliver() yields exactly what the oracle says, row by row', () => {
    fc.assert(fc.property(worldArb(false), (world) => { compare(world) }), { numRuns: 300 })
  })

  it('deliver() yields what the oracle says on a world with every example once', () => {
    const world = everyExample((i) => CHOICES[i % CHOICES.length], false)
    const rows = buildRows(world)
    const own = oracle(world, rows)
    // Not an empty comparison: both answers are in the world, and every kind was asked.
    expect(own.some((o) => o.s === 'ask')).toBe(true)
    expect(own.some((o) => o.s === 'deliver')).toBe(true)
    expect(own.some((o) => o.s === 'withhold')).toBe(true)
    expect(rows.map((r) => r.tier)).toContain('logged')
    compare(world)
  })

  it('deliver(): no withheld secret is in the stream, and every delivered row\'s secrets are', () => {
    fc.assert(fc.property(worldArb(false), (world) => {
      const rows = buildRows(world)
      const own = oracle(world, rows)
      const bytes = streamBytes(runDeliver(world, rows))
      rows.forEach((row, i) => {
        for (const secret of secretsOf(world, i, row)) {
          expect(bytes.includes(secret), `${row.id}: ${secret} ${isWithheld(own[i]) ? 'leaked' : 'is missing'}`).toBe(!isWithheld(own[i]))
        }
      })
    }), { numRuns: 300 })
  })
})

// The export worker is `out/main/export-worker.js`, which the unit legs build first.
sqlite.describe('the five formats, through the app\'s IPC path (Spec 077 T002, T014)', () => {
  {
    const control = everyExample(() => 'in', true)

    for (const format of FORMATS) {
      it(`${format} carries every row it should: positive control`, async () => {
        const rows = buildRows(control, new Map())
        const result = await exportBytes(control, format)
        // The plan's scope is the world's, once: the oracle and the export agree on the scope.
        if (format === 'json') expect(result.planScope).toEqual({ targets: IN_HOSTS, excludeTargets: EXCLUDED_HOSTS })
        let checked = 0
        rows.forEach((row, i) => {
          const carried = carriedBy(format, control, i, row)
          for (const secret of carried) {
            expect(result.bytes.includes(secret), `${format} does not carry ${secret} of ${row.id} (${control.rows[i].example.id})`).toBe(true)
            checked += 1
          }
        })
        expect(checked, `${format}: nothing was checked`).toBeGreaterThan(format === 'har' ? 0 : rows.length / 2)
      }, 120_000)
    }

    for (const format of FORMATS) {
      it.fails(`T014: ${format} carries no withheld row`, async () => {
        await failsOnlyWith(WithheldLeak, async () => {
          await fc.assert(fc.asyncProperty(worldArb(true), async (world) => {
            const rows = buildRows(world)
            const own = oracle(world, rows)
            const result = await exportBytes(world, format)
            assertNoLeak(format, world, rows, own, result.bytes)
          }), { numRuns: 10, seed: 20261204, endOnFailure: true })
        })
      }, 300_000)
    }

    it.fails('T041: the bundle has one stub per withheld chained row', async () => {
      await failsOnlyWith(StubCountMismatch, async () => {
        await fc.assert(fc.asyncProperty(worldArb(true), async (world) => {
          const rows = buildRows(world)
          const own = oracle(world, rows)
          const withheldChained = rows.filter((r, i) => r.tier === 'chained' && isWithheld(own[i])).length
          const result = await exportBytes(world, 'bundle')
          const found = stubCount(result.files)
          if (found !== withheldChained) throw new StubCountMismatch(found, withheldChained)
        }), { numRuns: 10, seed: 20261204, endOnFailure: true })
      })
    }, 300_000)
  }
})
