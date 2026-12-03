import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Count database walks, not calls to a helper: `iterateSnapshotEvents` calls
// itself from inside its own module, which a spy on the export cannot see.
// Every walk of the snapshot starts with one `queryEventsPage` call that has
// no cursor, and every further page of it carries one.
// `filtered` counts the starts that asked for one kind of row: a walk that
// narrows the query is not the whole snapshot, and the difference is what a
// default project pays for the withheld-row question (Spec 077 FR-046).
const walks = vi.hoisted(() => ({ starts: 0, pages: 0, filtered: 0 }))
vi.mock('../src/core/db/events', async importOriginal => {
  const original = await importOriginal<typeof import('../src/core/db/events')>()
  return {
    ...original,
    queryEventsPage: ((opts: Parameters<typeof original.queryEventsPage>[0]) => {
      walks.pages++
      if (!opts.cursor) {
        walks.starts++
        if (opts.agentType) walks.filtered++
      }
      return original.queryEventsPage(opts)
    }) as typeof original.queryEventsPage
  }
})

import { closeDB, getDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { buildExportPlan } from '../src/core/export-planning'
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
  walks.filtered = 0
  const plan = buildExportPlan(planProject(fixture.dir) as never, request)
  return { starts: walks.starts, pages: walks.pages, filtered: walks.filtered, included: plan.counts.included, examined: plan.counts.examined }
}

describe('the export plan reads the snapshot once for the event formats', () => {
  it.each([
    ['json', { format: 'json' }],
    ['ndjson, masked', { format: 'ndjson', maskOutOfScope: true }],
    ['timeline, range', { format: 'timeline', subset: { kind: 'time-range', since: 1000, before: 3000 } }],
    ['har', { format: 'har' }],
    ['json, scrubbed', { format: 'json', scrubPii: true }]
  ] satisfies Array<[string, ExportRequest]>)('%s: one walk', (_name, request) => {
    const { starts, included } = measured(request)
    expect(included).toBeGreaterThan(0)
    expect(starts).toBe(1)
  })

  it('pages the snapshot once, however many pages it spans', () => {
    getDB().transaction(() => {
      for (let n = 0; n < 1300; n++) addPlanFixtureEvent('events', `bulk-${n}`, 5000 + n, 'in.test', 'shell', 'command_end', { command: `bulk-${n}` })
    })()
    const { starts, pages, included, examined } = measured({ format: 'ndjson' })
    expect(included).toBeGreaterThan(1300)
    expect(starts).toBe(1)
    expect(pages).toBe(Math.ceil(examined / 512))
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

  it('the bundle no longer walks per figure: its only re-reads are the attachment listing', () => {
    const bundle = measured({ format: 'bundle' })
    const ndjson = measured({ format: 'ndjson' })
    // selection + figures are one walk, as for any format; the rest is
    // listExportAttachments and countExportAttachments.
    // Measured: 1 (selection and every figure) + 1 read that finds the rows
    // this export leaves out, so an attachment can follow them (Spec 077
    // FR-046) + 5 reads of the selected events by the attachment listing
    // (screenshots, cast attribution, cast references, body refs, artifacts) +
    // 2 by the counts (screenshot/body refs, then artifacts). The withheld read
    // replaced the screenshot-only one it used to make, so the total did not
    // move; the fixture has marks, so that read is the whole snapshot here and
    // the case below pins what a project without marks pays instead. The old
    // plan made 15 here.
    expect(bundle.starts).toBe(10)
    expect(bundle.starts).toBeGreaterThan(ndjson.starts)
  })

  // The default project has no marks, so nothing can hold a recording back and
  // the withheld-row question is answered from the screenshot rows alone. That
  // read replaces the screenshot-only read the listing used to make, so the
  // total does not move and the whole-snapshot walk is not paid for.
  it('a bundle with no marks reads the screenshot rows, not the whole snapshot, for withheld rows', () => {
    const marked = measured({ format: 'bundle' })
    expect(marked.filtered).toBe(0)
    getDB().prepare('DELETE FROM do_not_export').run()
    const clean = measured({ format: 'bundle' })
    // Same number of walks, one of them narrowed: the four marked rows now
    // travel, so `included` moves by four and is not part of this pin.
    expect(clean.starts).toBe(marked.starts)
    expect(clean.filtered).toBe(1)
  })
})
