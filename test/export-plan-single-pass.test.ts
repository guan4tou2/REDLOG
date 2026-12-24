import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Count database walks, not calls to a helper: `iterateSnapshotEvents` calls
// itself from inside its own module, which a spy on the export cannot see.
// Every walk of the snapshot starts with one `queryEventsPage` call that has
// no cursor, and every further page of it carries one.
//
// The page query is mocked where it is DEFINED (`db/event-queries`), so every
// reader sees the count: `db/events` re-exports it for the selection and the
// writers, and `delivery/load.ts` imports it directly (`deliver()`'s judging
// snapshot). A mock of the re-export alone missed that one. Since slice D5c the
// delivery marks are not read through the page query: `delivery/marks.ts` asks
// one statement on the `(agent_type, subtype)` index, which
// `test/delivery/marks.test.ts` pins. The `marks` class stays, and is asserted
// to be 0, so a marks read that goes back to paging fails here. A walk is
// classified by what it asked:
//   marks    - the delivery marks: `agentType: 'system'`, chained tier
//   loot     - the file mask reads only prior loot hits, even outside the selection
//   narrowed - any other walk that asked for one kind of row (the withheld-row
//              question of Spec 077 FR-046 for a project with no marks)
//   full     - a walk of the whole snapshot or of the selection
const walks = vi.hoisted(() => ({ starts: 0, pages: 0, marks: 0, loot: 0, lootPages: 0, narrowed: 0 }))
vi.mock('../src/core/db/event-queries', async importOriginal => {
  const original = await importOriginal<typeof import('../src/core/db/event-queries')>()
  return {
    ...original,
    queryEventsPage: ((opts: Parameters<typeof original.queryEventsPage>[0]) => {
      walks.pages++
      if (opts.agentType === 'loot') walks.lootPages++
      if (!opts.cursor) {
        walks.starts++
        if (opts.agentType === 'system' && opts.tier === 'chained') walks.marks++
        else if (opts.agentType === 'loot') walks.loot++
        else if (opts.agentType) walks.narrowed++
      }
      return original.queryEventsPage(opts)
    }) as typeof original.queryEventsPage
  }
})

import { closeDB, getDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { buildExportPlan, validateExportSources } from '../src/core/export-planning'
import type { ExportRequest } from '../src/core/export-plan'
import { addPlanFixtureEvent, createPlanFixture, planProject, type PlanFixture } from './helpers/export-plan-fixture'

// `buildExportPlan` used to read the whole snapshot eight times for an event
// format (once to select, then once per figure and once more for the digest):
// 137 s on a 198k-event project (#660). The figures are folded into the
// selection walk now. test/export-plan-golden.test.ts pins what they say.
let fixture: PlanFixture
beforeEach(() => { fixture = createPlanFixture() })
afterEach(() => { closeDB(); closeHttpBodyIndex(); fs.rmSync(fixture.dir, { recursive: true, force: true }) })

function measured(request: ExportRequest) {
  walks.starts = 0
  walks.pages = 0
  walks.marks = 0
  walks.narrowed = 0
  walks.loot = 0
  walks.lootPages = 0
  const plan = buildExportPlan(planProject(fixture.dir) as never, request)
  return { starts: walks.starts, pages: walks.pages, loot: walks.loot, lootPages: walks.lootPages, marks: walks.marks, narrowed: walks.narrowed, full: walks.starts - walks.marks - walks.narrowed - walks.loot, included: plan.counts.included, examined: plan.counts.examined, unanswered: plan.counts.unanswered }
}

describe('the export plan reads the snapshot a fixed number of times for the event formats', () => {
  it.each([
    ['json', { format: 'json' }],
    ['ndjson, masked', { format: 'ndjson', includeOutOfScope: false }],
    ['timeline, range', { format: 'timeline', subset: { kind: 'time-range', since: 1000, before: 3000 } }],
    ['json, scrubbed', { format: 'json', scrubPii: true }]
  ] satisfies Array<[string, ExportRequest]>)('%s: two walks, one more for the question groups, and every figure rides the selection walk', (_name, request) => {
    const { starts, marks, loot, included, unanswered } = measured(request)
    expect(included).toBeGreaterThan(0)
    // 1. `deliver()`'s judging snapshot: every row at the basis, cut down
    //    (`loadDeliveryRequest`)
    // 2. the selection, which every figure and the digest fold into
    // 3. the selection again, for the question groups (Spec 077 FR-025): the
    //    rows of walk 2 are spent, and only a plan with rows nobody has
    //    answered for asks. This fixture has such rows (targetless commands).
    // The figures themselves add no walk.
    expect(unanswered).toBeGreaterThan(0)
    expect(starts - loot).toBe(3)
    expect(loot).toBe(1)
    expect(marks).toBe(0)
  })

  it('har: two walks, because the plan has nothing unanswered to put in groups', () => {
    const { starts, marks, loot, unanswered } = measured({ format: 'har' })
    expect(unanswered).toBe(0)
    expect(starts - loot).toBe(2)
    expect(loot).toBe(1)
    expect(marks).toBe(0)
  })

  it('pages the snapshot once, however many pages it spans', () => {
    getDB().transaction(() => {
      for (let n = 0; n < 1300; n++) addPlanFixtureEvent('events', `bulk-${n}`, 5000 + n, 'in.test', 'shell', 'command_end', { command: `bulk-${n}` })
    })()
    const { starts, pages, loot, lootPages, included, examined } = measured({ format: 'ndjson' })
    expect(included).toBeGreaterThan(1300)
    expect(starts - loot).toBe(3)
    expect(loot).toBe(1)
    // The judging snapshot, the selection and the selection again for the
    // question groups each page the same rows at 512 a page (this project has no
    // row outside the selection).
    expect(pages - lootPages).toBe(3 * Math.ceil(examined / 512))
  })

  it('a HAR of the HTTP view adds only the walk its stream-only-flow count needs', () => {
    const http = { kind: 'selection', projection: 'http', filter: {} } as const
    const har = measured({ format: 'har', subset: http })
    // Resolving a selection is its own reader (it pages the query, then walks
    // the snapshot for companions); the figures add nothing to it. The HAR-only
    // stream-only-flow count is the one extra walk, since it must see flows
    // the selection left out.
    expect(har.starts).toBe(measured({ format: 'json', subset: http }).starts + 1)
  })

  it('the bundle lists and counts its files in the walk that selects', () => {
    const bundle = measured({ format: 'bundle' })
    // The bundle is masked like the files (Spec 077 T052): one loot read.
    expect(bundle.loot).toBe(1)
    const ndjson = measured({ format: 'ndjson' })
    // 1 for `deliver()`'s judging snapshot + 1 (selection, every figure, and
    // now the attachment listing and its counts) + 1 read that finds the rows
    // this export leaves out, so an attachment can follow them (Spec 077
    // FR-046) + 1 for the question groups (the fixture has rows nobody has
    // answered for) = 4. The fixture has marks, so the withheld read is the
    // whole snapshot here and the case below pins what a project without marks
    // pays instead. The listing used to read the selected events six times and
    // the counts twice, each a walk of the snapshot: 12 here, and 15 before
    // the figures were folded.
    // + 1 for the loot the delivery mask reads, as NDJSON's = 5.
    expect(bundle.starts).toBe(5)
    // The bundle's extra read is the withheld rows; it reads the loot as
    // NDJSON does.
    expect(bundle.starts).toBe(ndjson.starts + 1)
    expect(ndjson.loot).toBe(1)
  })

  it('a bounded bundle adds one read: the snapshot its recordings are attributed from', () => {
    const subset = { kind: 'session', ...fixture.activity } as const
    const json = measured({ format: 'json', subset })
    const bundle = measured({ format: 'bundle', subset })
    expect(bundle.included).toBeGreaterThan(0)
    expect(bundle.unanswered).toBe(json.unanswered)
    // A whole project is its own context. A session export attributes a
    // recording from every row of the snapshot, selected or not: one read of
    // it. The other read the bundle adds is the withheld rows. Before the
    // listing rode the selection walk this bundle made 19 reads, not 6: the
    // listing read the snapshot twice and the selection four times, and a
    // session selection is several reads each time.
    expect(bundle.full).toBe(json.full + 2)
  })

  it('validating a bundle plan before it is written reads the selection once', () => {
    const plan = buildExportPlan(planProject(fixture.dir) as never, { format: 'bundle' })
    walks.starts = 0
    walks.marks = 0
    walks.narrowed = 0
    walks.loot = 0
    expect(validateExportSources(planProject(fixture.dir) as never, plan)).toEqual({ ok: true })
    // The judging snapshot, the selection (the evidence digest, the listing and
    // the counts together) and the withheld rows. It was eleven: the listing
    // and the counts read the selection eight more times.
    expect(walks.starts - walks.loot).toBe(3)
  })

  // The default project has no marks, so nothing can hold a recording back and
  // the withheld-row question is answered from the screenshot rows alone. That
  // read replaces the screenshot-only read the listing used to make, so the
  // total does not move and the whole-snapshot walk is not paid for.
  it('a bundle with no marks reads the screenshot rows, not the whole snapshot, for withheld rows', () => {
    const marked = measured({ format: 'bundle' })
    expect(marked.narrowed).toBe(0)
    // Below the normal append-only guard: the fixture's one delivery mark goes.
    getDB().exec('DROP TRIGGER no_delete_events')
    getDB().prepare("DELETE FROM events WHERE id = 'mark-1'").run()
    const clean = measured({ format: 'bundle' })
    // Same number of walks, one of them narrowed: the four marked rows now
    // travel, so `included` moves and is not part of this pin.
    expect(clean.starts).toBe(marked.starts)
    expect(clean.narrowed).toBe(1)
  })
})
