// Spec 077 T002, slice A — no exit carries a withheld row (FR-091).
//
// Covers the in-memory `deliver()` and the five file formats (`json`, `ndjson`,
// `timeline`, `har`, `bundle`) through the app's own IPC path. The world, the
// oracle and the predicates are in `no-withheld-world.ts`, which also describes
// what is and is not modelled.
//
// RED today, each an `it.fails` that names the task which turns it:
//   - T014 (the planned path of the five formats): green since slice D2, which
//     sends the export plan through `deliver()`. The API's direct paths are
//     `no-withheld-api.property.test.ts`.
//   - T041: green since the v5 bundle (Spec 077 FR-042) writes one stub per
//     withheld chained row.
//
// Attachments on the file bundle, three cases:
//   - a positive control: with every row in scope, every screenshot file and
//     every recorded command is in the bundle;
//   - #988, green: the operator's exclusion mark (`excludeRow`, what the app's
//     toggle writes) keeps the row's screenshot and its recording out;
//   - T043, green: the bundle's attachments follow their rows. A screenshot
//     travels with a delivered row only; a recording holding a command the
//     operator excluded stays out. A recording that holds only out-of-scope or
//     unanswered commands travels by ruling (R30, FR-046), and the case does
//     not ask about it.
//
// The API exits are in `no-withheld-api.property.test.ts` (T016).
//
// SC-001 asks for 10,000 cases per exit. This file runs 300 in memory and 10 per
// DB exit while those exits are RED.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as fc from 'fast-check'
import { requires } from '../helpers/requires'
import { deliver, type DeliverableRow, type DeliveryItem, type DeliveryMask, type DeliverySummary } from '../../src/core/delivery/deliver'
import { deliveryRedactionPolicy, redactForDelivery } from '../../src/core/delivery/redact'
import type { ParsedMark } from '../../src/core/delivery/selectors'
import {
  CHOICES, EXCLUDED_HOSTS, IN_HOSTS, StubCountMismatch, WithheldLeak,
  assertNoLeak, bodyText, buildRows, everyExample, filesUnder, harCarried,
  asRecorded, assertAttachmentsFollow, attachmentWorldArb, isRecorded, isScreenshot, markEffect, seedAttachments, shotText,
  isWithheld, oracle, secretsOf, seedProject, seedRulePrivacy, teardownProject, worldArb,
  type Own, type World
} from './no-withheld-world'

// data-export.ts imports `dialog` and `shell`; nothing here opens either.
vi.mock('electron', () => ({ shell: { showItemInFolder: vi.fn() }, dialog: {} }))

const sqlite = requires('better-sqlite3')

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

function runDeliver(world: World, rows: DeliverableRow[], redact?: DeliveryMask): DeliveryItem<DeliverableRow>[] {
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
    replacementsOf: () => ({}),
    redact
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

/** One project, one export, torn down in every path. */
async function exportBytes(world: World, format: Format, prepare?: (world: World, dir: string) => void | Promise<void>): Promise<ExitResult> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-no-withheld-'))
  try {
    await seedProject(world, dir)
    await prepare?.(world, dir)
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
    await teardownProject(dir)
  }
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

// fast-check reports a failed property as an Error of its own and keeps the
// error the property threw only as its `cause`, which a test report does not
// print. 4.x could put it in the message with `includeErrorInReport`; 5.x took
// that option off `fc.assert`. Re-throw the property's own error with the
// counterexample report under it, so the report names the assertion that
// failed: test/delivery/mutations.test.ts tells a killed mutation from a crash
// by that name.
async function assertProperty(run: () => unknown): Promise<void> {
  try {
    await run()
  } catch (e) {
    const cause = e instanceof Error ? e.cause : undefined
    if (!(cause instanceof Error)) throw e
    const frames = (cause.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line))
    cause.message = `${cause.message}\n\n${(e as Error).message}`
    cause.stack = [`${cause.name}: ${cause.message}`, ...frames].join('\n')
    throw cause
  }
}

describe('deliver() against the oracle (Spec 077 T002, T009)', () => {
  it('deliver() yields exactly what the oracle says, row by row', async () => {
    await fc.assert(fc.property(worldArb(false), (world) => { compare(world) }), { numRuns: 300 })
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

  it('deliver(): no withheld secret is in the stream, and every delivered row\'s secrets are', async () => {
    await assertProperty(() => fc.assert(fc.property(worldArb(false), (world) => {
      const rows = buildRows(world)
      const own = oracle(world, rows)
      const bytes = streamBytes(runDeliver(world, rows))
      rows.forEach((row, i) => {
        for (const secret of secretsOf(world, i, row)) {
          expect(bytes.includes(secret), `${row.id}: ${secret} ${isWithheld(own[i]) ? 'leaked' : 'is missing'}`).toBe(!isWithheld(own[i]))
        }
      })
    }), { numRuns: 300 }))
  })
})

// FR-092 at the exit: a denylisted value planted in every row leaves through
// no delivered row, and `summary.redacted` counts exactly the delivered rows
// that carried one. The mutation check (test/delivery/mutations.test.ts) holds
// "skip masking" to this case.
const planted = (i: number): string => `zq-planted-r${i}-canary`
const plantedName = 'operator_note'
function plant(rows: DeliverableRow[]): DeliverableRow[] {
  return rows.map((row, i) => ({ ...row, data: { ...row.data, [plantedName]: `see ${planted(i)} here` } }))
}
function denylistMask(rows: DeliverableRow[]): DeliveryMask {
  const policy = deliveryRedactionPolicy({ denylist: rows.map((_, i) => planted(i)), lootValues: [] })
  return (row) => {
    const out = redactForDelivery(row, policy)
    return out.data === row.data ? row : { ...row, data: out.data }
  }
}

describe('deliver() with the delivery mask (Spec 077 FR-092, at the exit)', () => {
  it('deliver(): no planted denylist value is in the stream, and the redacted count is the rows that carried one', async () => {
    await assertProperty(() => fc.assert(fc.property(worldArb(false), (world) => {
      const rows = plant(buildRows(world))
      const own = oracle(world, rows)
      const items = runDeliver(world, rows, denylistMask(rows))
      const bytes = streamBytes(items)
      rows.forEach((row, i) => expect(bytes.includes(planted(i)), `${row.id}: ${planted(i)} left the exit`).toBe(false))
      const summary = items.find((item): item is DeliverySummary => item.kind === 'summary')!
      const delivered = own.filter((o) => o.s === 'deliver').length
      expect(summary.redacted).toBe(delivered)
      expect(items.filter((item) => item.kind === 'row' && item.redacted)).toHaveLength(delivered)
      // Positive control: without the mask the same stream carries each delivered plant.
      const raw = streamBytes(runDeliver(world, rows))
      rows.forEach((row, i) => expect(raw.includes(planted(i))).toBe(!isWithheld(own[i])))
    }), { numRuns: 200 }))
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
      it(`T014: ${format} carries no withheld row`, async () => {
        {
          await fc.assert(fc.asyncProperty(worldArb(true), async (world) => {
            const rows = buildRows(world)
            const own = oracle(world, rows)
            const result = await exportBytes(world, format)
            assertNoLeak(format, world, rows, own, result.bytes)
          }), { numRuns: 10, seed: 20261204, endOnFailure: true })
        }
      }, 300_000)
    }

    it.each(FORMATS)('T039: %s bytes leave private policy and selector text behind', async format => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-rule-privacy-home-'))
      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      try {
        let privateTerms: string[] = []
        const control = everyExample(() => 'in', true)
        const result = await exportBytes(control, format, async (_world, dir) => { privateTerms = await seedRulePrivacy(dir) })
        expect(privateTerms).toHaveLength(14)
        for (const term of privateTerms) expect(result.bytes).not.toContain(term)
        if (format !== 'har') expect(result.bytes).toContain('pattern_salted_sha256')
      } finally {
        vi.unstubAllEnvs()
        fs.rmSync(home, { recursive: true, force: true })
      }
    }, 120_000)

    it('T041: the bundle has one stub per withheld chained row', async () => {
      await fc.assert(fc.asyncProperty(worldArb(true), async (world) => {
        const rows = buildRows(world)
        const own = oracle(world, rows)
        const withheldChained = rows.filter((r, i) => r.tier === 'chained' && isWithheld(own[i])).length
        const result = await exportBytes(world, 'bundle')
        const found = stubCount(result.files)
        if (found !== withheldChained) throw new StubCountMismatch(found, withheldChained)
      }), { numRuns: 10, seed: 20261204, endOnFailure: true })
    }, 300_000)

    it('bundle carries every attachment it should: positive control', async () => {
      const world = asRecorded(everyExample(() => 'in', true))
      const rows = buildRows(world)
      const result = await exportBytes(world, 'bundle', seedAttachments)
      let checked = 0
      rows.forEach((row, i) => {
        if (isScreenshot(world, i)) {
          expect([...result.files.values()].some((t) => t.includes(shotText(i))), `no file carries the screenshot of ${row.id}`).toBe(true)
          checked += 1
        }
        if (isRecorded(world, i)) {
          const command = String((row.data as Record<string, unknown>).command)
          const inCast = [...result.files].some(([name, t]) => name.split(path.sep).includes('casts') && t.includes(command))
          expect(inCast, `no cast file carries the command of ${row.id}`).toBe(true)
          checked += 1
        }
      })
      expect(rows.some((_, i) => isScreenshot(world, i)), 'the world has no screenshot row').toBe(true)
      expect(rows.some((_, i) => isRecorded(world, i)), 'the world has no recorded row').toBe(true)
      expect(checked).toBeGreaterThan(1)
    }, 120_000)

    it('#988: a do-not-export mark keeps its row\'s attachments out of the bundle', async () => {
      const holds = (world: World, i: number): boolean => markEffect(world, i) === 'withhold'
      await fc.assert(fc.asyncProperty(
        attachmentWorldArb.filter((w) => w.rows.some((_, i) => (isScreenshot(w, i) || isRecorded(w, i)) && holds(w, i))),
        async (world) => {
          const rows = buildRows(world)
          const { excludeRow } = await import('../helpers/operator-exclusion')
          const result = await exportBytes(world, 'bundle', (w, dir) => {
            seedAttachments(w, dir)
            w.rows.forEach((_, i) => { if (holds(w, i)) excludeRow(`r${i}`, 'withhold', { engagementId: 'eng-1', operatorId: 'op' }) })
          })
          assertAttachmentsFollow(world, rows, result.files, { screenshot: (i) => holds(world, i), recording: (i) => holds(world, i) })
        }
      ), { numRuns: 10, seed: 20261204 })
    }, 300_000)

    it('T043: attachments follow their rows', async () => {
      {
        const heldShot = (own: Own[], i: number): boolean => isWithheld(own[i])
        const heldCast = (own: Own[], i: number): boolean => { const o = own[i]; return o.s === 'withhold' && o.reason === 'operator-excluded' }
        await fc.assert(fc.asyncProperty(
          attachmentWorldArb.filter((w) => {
            const own = oracle(w, buildRows(w))
            return w.rows.some((_, i) => (isScreenshot(w, i) && heldShot(own, i)) || (isRecorded(w, i) && heldCast(own, i)))
          }),
          async (world) => {
            const rows = buildRows(world)
            const own = oracle(world, rows)
            const result = await exportBytes(world, 'bundle', seedAttachments)
            assertAttachmentsFollow(world, rows, result.files, { screenshot: (i) => heldShot(own, i), recording: (i) => heldCast(own, i) })
          }
        ), { numRuns: 10, seed: 20261204, endOnFailure: true })
      }
    }, 300_000)
  }
})
