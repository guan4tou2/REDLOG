// Spec 077 T030 — the question-count measurement (SC-003, plan D15 "量測").
//
// What is measured: on a labelled sample, how many questions the export dialog
// asks. Day 1 is 2,000 rows; day 2 adds 500. Three numbers, as SC-003 reads
// after ruling 27 (docs/records/2026-12-04/DECISIONS.md §11):
//
//   - first export: at most 30 questions (groups), not counting the groups whose
//     every row is a `dns` row. Out-of-scope DNS rows are asked about, one group
//     per host (R23), and the owner accepted that cost; ruling 27 keeps those
//     groups out of this threshold. The count with them is reported too.
//   - second export: at most 10 new questions, every group counted.
//   - misgrouped: at most 20 rows (1%) whose group answer disagrees with their
//     own label. RED today: a program the sample uses for both work and
//     housekeeping (`python3`, `cat`, `vim`) is one `cmd:` group. That case is
//     `it.fails` until T104.
//
// The operator is simulated as plan D15 says: every group is answered by the
// majority label of its rows (a tie withholds, as state.ts does), with "always
// from now on" ticked. Rules do not exist yet (T033), so "always from now on" is
// simulated by group key: a day-2 group whose key was answered on day 1 is not
// a new question (FR-013: a rule's match comes from the group key). Marks are
// written as `ids` marks through the real writer; the groups come from the real
// `questionGroups`; rows go in through the real `ingest()` with the target
// extractors loaded, so targets are found in command text as in the app.
// Companion rows the pipeline writes (a `file_transfer` row for
// `python3 -m http.server`, a `credential_use` row for `msfvenom -p`) take the
// label of the row that produced them.
//
// The fixture is synthetic: its composition is in
// test/fixtures/delivery/generate-engagement-a.mjs. An operator's own sample
// can be measured with scripts/measure-delivery-questions.mjs and is never
// committed.
//
// Not covered: rules themselves (T033), `split` (a group split by session), and
// the "clear content" path.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { requires } from '../helpers/requires'
import { loadBuiltinTargetExtractors, unloadBuiltinTargetExtractors } from '../helpers/builtin-extractors'

const sqlite = requires('better-sqlite3')

interface Line {
  ts: number
  agent_type: string
  target_id?: string
  data: Record<string, unknown>
  _label: 'deliver' | 'exclude'
}
interface GroupCount { key: string; size: number; deliver: number; exclude: number; dnsOnly: boolean }
interface Measurement {
  /** Day-1 groups, not counting the DNS-only ones (ruling 27). */
  first: number
  /** Day-1 groups, all of them. */
  firstWithDns: number
  /** Day-2 groups whose key was not answered on day 1, all of them. */
  second: number
  misgrouped: number
  noTargetShare: number
  dnsGroups: { day1: number; day2New: number }
  rows: { day1: number; day2: number }
  day1Groups: GroupCount[]
  day2NewGroups: GroupCount[]
}

const FIXTURES = path.join(process.cwd(), 'test', 'fixtures', 'delivery')
const env = process.env
const DAY1 = env.REDLOG_MEASURE_DAY1 ?? path.join(FIXTURES, 'engagement-a.ndjson')
const DAY2 = env.REDLOG_MEASURE_DAY2 ?? path.join(FIXTURES, 'engagement-a-day2.ndjson')
const SCOPE_FILE = env.REDLOG_MEASURE_SCOPE ?? path.join(FIXTURES, 'engagement-a.scope.json')
const committed = !env.REDLOG_MEASURE_DAY1 && !env.REDLOG_MEASURE_DAY2 && !env.REDLOG_MEASURE_SCOPE

const readLines = (file: string): Line[] =>
  fs.readFileSync(file, 'utf-8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as Line)

sqlite.describe('question count on a labelled sample (Spec 077 T030, SC-003)', () => {
  let dir = ''
  let cleanup: () => void = () => {}
  let m: Measurement | undefined

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-measure-'))
    const dbMod = await import('../../src/core/db/index')
    const { closeHttpBodyIndex } = await import('../../src/core/http-body-index')
    const I = await import('../../src/core/ingest')
    const Q = await import('../../src/core/db/event-queries')
    const P = await import('../../src/core/export-plan')
    const L = await import('../../src/core/delivery/load')
    const G = await import('../../src/core/delivery/groups')
    const M = await import('../../src/core/delivery/marks')
    // Scanner rows open http-body-index.db beside the project database and
    // closeDB() does not close it; Windows refuses to delete an open file.
    cleanup = () => {
      unloadBuiltinTargetExtractors()
      closeHttpBodyIndex()
      dbMod.closeDB()
    }

    const engagementId = 'eng-measure'
    const operator = { engagementId, operatorId: 'op-measure' }
    const scope = JSON.parse(fs.readFileSync(SCOPE_FILE, 'utf-8')) as { targets: string[]; excludeTargets: string[] }
    const label = new Map<string, 'deliver' | 'exclude'>()

    dbMod.initDB(dir)
    dbMod.bindDBEngagement(engagementId)
    loadBuiltinTargetExtractors()

    /** Ingest a day, record every row's label; returns the rows with no target. */
    const ingestDay = (lines: Line[]): number => {
      let noTarget = 0
      for (const item of lines) {
        const r = I.ingest({
          agentType: item.agent_type, data: item.data, engagementId, operatorId: operator.operatorId,
          occurredAt: item.ts, ...(item.target_id ? { targetId: item.target_id } : {})
        })
        expect(r.event, JSON.stringify(item)).not.toBeNull()
        if (!r.event) continue
        label.set(r.event.id, item._label)
        for (const c of r.companions) label.set(c.id, item._label)
        if (r.event.targetId == null) noTarget++
      }
      return noTarget
    }

    /** A new snapshot each time: marks written after an old one are not read. */
    const ask = () => {
      const basis = P.takeExportSnapshot()
      const request = L.loadDeliveryRequest({
        rows: Q.queryEvents({ limit: 100_000 }), basis, scope, includeOutOfScope: false
      })
      return G.questionGroups(request)
    }

    const count = (key: string, ids: string[]): GroupCount => {
      let deliver = 0
      let exclude = 0
      let dnsOnly = true
      for (const id of ids) {
        const row = Q.queryEventById(id)
        if (row?.agentType !== 'dns') dnsOnly = false
        const l = label.get(id)
        if (l === undefined) {
          const sub = row ? (row.data as Record<string, unknown>).subtype : undefined
          throw new Error(`row ${id} has no label (agentType ${row?.agentType}, subtype ${String(sub)})`)
        }
        if (l === 'deliver') deliver++
        else exclude++
      }
      return { key, size: ids.length, deliver, exclude, dnsOnly }
    }

    const day1 = readLines(DAY1)
    const noTargetShare = ingestDay(day1) / day1.length

    const answered = new Set<string>()
    const day1Groups: GroupCount[] = []
    let misgrouped = 0
    for (const group of ask()) {
      const c = count(group.key, group.ids)
      const majority = c.deliver > c.exclude ? 'deliver' : 'exclude'
      misgrouped += majority === 'deliver' ? c.exclude : c.deliver
      M.writeDeliveryMark(
        { decision: majority === 'deliver' ? 'deliver' : 'withhold', reason: 'answer', selector: { t: 'ids', ids: group.ids } },
        operator
      )
      answered.add(group.key)
      day1Groups.push(c)
    }
    expect(ask(), 'every day-1 question is answered').toEqual([])

    const day2 = readLines(DAY2)
    ingestDay(day2)
    const day2NewGroups: GroupCount[] = []
    for (const group of ask()) {
      if (answered.has(group.key)) continue
      day2NewGroups.push(count(group.key, group.ids))
    }

    m = {
      first: day1Groups.filter((g) => !g.dnsOnly).length,
      firstWithDns: day1Groups.length,
      second: day2NewGroups.length,
      misgrouped,
      noTargetShare,
      dnsGroups: { day1: day1Groups.filter((g) => g.dnsOnly).length, day2New: day2NewGroups.filter((g) => g.dnsOnly).length },
      rows: { day1: day1.length, day2: day2.length },
      day1Groups,
      day2NewGroups
    }
    if (env.REDLOG_MEASURE_OUT) fs.writeFileSync(env.REDLOG_MEASURE_OUT, JSON.stringify(m, null, 2))
    // SC-003: the three numbers appear in every CI log, not only when one fails.
    console.log(`[SC-003] first ${m.first} (${m.dnsGroups.day1} DNS-only groups not counted, ${m.firstWithDns} with them), second ${m.second}, misgrouped ${m.misgrouped}`)
  }, 300_000)

  afterAll(() => {
    cleanup()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('asks at most 30 questions on the first export, DNS-only groups not counted (ruling 27), and at most 10 new ones on the second', () => {
    expect(m, 'the measurement did not run').toBeDefined()
    const r = m as Measurement
    if (committed) {
      expect(r.noTargetShare, 'plan D15: about 30% of rows have no target').toBeGreaterThanOrEqual(0.25)
      expect(r.noTargetShare).toBeLessThanOrEqual(0.35)
    }
    expect.soft(r.first, 'SC-003 (ruling 27): the first export needs at most 30 answers, DNS-only groups not counted').toBeLessThanOrEqual(30)
    expect.soft(r.second, 'SC-003: the second export needs at most 10 new answers').toBeLessThanOrEqual(10)
  })

  // RED until T104: a program used for both work and housekeeping is one group.
  it.fails('T104: at most 20 rows (1%) disagree with their group answer (SC-003)', () => {
    // When the measurement did not run this returns without throwing, so the
    // case is reported as a failure instead of passing as an expected one.
    if (m === undefined) return
    expect(m.misgrouped).toBeLessThanOrEqual(20)
  })
})
