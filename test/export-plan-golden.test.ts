import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { closeDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { buildExportPlan } from '../src/core/export-planning'
import type { ExportRequest } from '../src/core/export-plan'
import { createPlanFixture, planCases, planProject, type PlanFixture } from './helpers/export-plan-fixture'
import GOLDEN from './fixtures/export-plan-golden.json'

// What `buildExportPlan` computes, pinned. GOLDEN was taken from the
// implementation that read the snapshot once per counter and once more for the
// digest (origin/main fd9754bb), on this exact fixture, before the plan step
// was folded into a single walk. `counts`, `selectedEventIds`, both digests and
// the attachment listing must stay byte-identical across any change to how the
// plan is computed. Regenerate only for a deliberate contract change:
//   REDLOG_PRINT_GOLDEN=1 npx vitest run test/export-plan-golden.test.ts
// Regenerated for Spec 077 T015 (the plan asks `deliver()`): see the changes
// listed in the report of that change; the counts have new names, rows the scope
// does not answer are withheld, and the fixture's rows carry the `_ingest` stamp.
// Regenerated again for T014 part 2 (FR-046): a screenshot whose rows are all
// withheld no longer travels; the three bundle cases list s1.png no more.
// FR-054 adds the unredactable flag to the bundle attachment listing. The
// selection, counts and digests of the selected bytes are unchanged.
let fixture: PlanFixture
beforeEach(() => {
  fixture = createPlanFixture()
  // The scrubbed golden must not depend on the actual OS user's identity.
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(fixture.dir, 'operator-home'))
  vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), username: 'fixture-operator' })
  vi.spyOn(os, 'hostname').mockReturnValue('redlog-golden.example')
})
afterEach(() => {
  vi.restoreAllMocks()
  closeDB()
  closeHttpBodyIndex()
  fs.rmSync(fixture.dir, { recursive: true, force: true })
})

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function observePlan(dir: string, request: ExportRequest) {
  const plan = buildExportPlan(planProject(dir) as never, request)
  return {
    counts: plan.counts,
    ids: { n: plan.selectedEventIds.length, sha: sha(plan.selectedEventIds) },
    evidence: plan.selectedEvidenceDigest,
    attachmentDigest: plan.attachmentDigest,
    attachments: sha(plan.attachments)
  }
}

describe('buildExportPlan', () => {
  const names = planCases({} as never).map(([name]) => name)
  it('has a golden for every case and no stale ones', () => {
    if (process.env.REDLOG_PRINT_GOLDEN) return
    expect(Object.keys(GOLDEN).sort()).toEqual([...names].sort())
  })

  it.each(names)('%s computes what the multi-walk plan computed', name => {
    const request = planCases(fixture.activity).find(([n]) => n === name)![1]
    // A single JSON round trip drops `undefined` the way the golden file did.
    const seen = JSON.parse(JSON.stringify(observePlan(fixture.dir, request)))
    if (!/empty|window/.test(name)) expect(seen.ids.n).toBeGreaterThan(0)
    if (process.env.REDLOG_PRINT_GOLDEN) console.log(`GOLDEN ${name} ${JSON.stringify(seen)}`)
    else expect(seen).toEqual((GOLDEN as Record<string, unknown>)[name])
  })

  it('exercises every counter the plan reports, so the pin is not trivially zero', () => {
    const seen = observePlan(fixture.dir, { format: 'json' })
    // The mark names 4 rows; it withholds the rest of their flows with them
    // (req-6 takes res-6 and chunk-6, res-8 takes req-8): 7.
    expect(seen.counts).toMatchObject({ operatorExcluded: 7, includedOutOfScope: 0, cleared: 0, reclassified: 0 })
    for (const key of ['inScope', 'outOfScope', 'unanswered', 'unsupported', 'truncatedOutputs', 'pauseWindows', 'interruptedRecordings', 'interruptedCommands'] as const) {
      expect(seen.counts[key], key).toBeGreaterThan(0)
    }
    // Every row the operator sanitized is out of scope, so they are redacted only when out-of-scope rows are included.
    expect(seen.counts.redacted).toBe(0)
    const open = observePlan(fixture.dir, { format: 'json', includeOutOfScope: true }).counts
    expect(open.includedOutOfScope).toBeGreaterThan(0)
    expect(open.redacted).toBeGreaterThan(0)
    expect(seen.counts.captureGaps!.length).toBeGreaterThan(1)
    expect(observePlan(fixture.dir, { format: 'har' }).counts.partialHttpFlows).toBeGreaterThan(0)
    const outside = observePlan(fixture.dir, { format: 'har', subset: { kind: 'selection', projection: 'http', filter: { since: 3400, before: 3700 } } }).counts
    expect(outside.partialHttpFlowsOutside).toBeGreaterThan(0)
    expect(observePlan(fixture.dir, { format: 'har', subset: { kind: 'selection', projection: 'http', filter: {}, http: { statusPrefix: '4' } } }).counts.exchanges).toBeGreaterThan(0)
    expect(observePlan(fixture.dir, { format: 'bundle' }).counts.attachmentsIncluded).toBeGreaterThan(0)
  })
})
