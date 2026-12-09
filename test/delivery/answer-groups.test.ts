// Spec 077 T032 (FR-025, FR-026, FR-027, FR-035, FR-003): the rows a plan cannot
// place are put to the operator in groups, and an answer is a delivery mark.
//
// Rows are real: a temp project, the real ingest door. Commands run in no
// target, so `deliver` can place none of them and every row is `ask`. The IPC
// half registers the handlers the way test/delivery/excluded-toggle.test.ts does.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from '../helpers/requires'

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') }, dialog: {} }))

const sqlite = requires('better-sqlite3')

type Handler = (_event: unknown, ...args: unknown[]) => unknown
type Plan = import('../../src/core/export-plan').ExportPlan

const who = { engagementId: 'eng-1', operatorId: 'op-1' }

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let handlers: Map<string, Handler>
let registry: import('../../src/core/export-plan').ExportPlanRegistry
let clock = 0
let active: { id: string; path: string } | null

const call = (name: string, ...args: unknown[]): unknown => handlers.get(name)!({}, ...args)

sqlite.describe('question groups and the answer mark (Spec 077 T032)', () => {
  let ingestEvent: typeof import('../../src/core/ingest').ingestEvent
  let queryEvents: typeof import('../../src/core/db/event-queries').queryEvents
  let buildExportPlan: typeof import('../../src/core/export-planning').buildExportPlan
  let writeAnswerMarks: typeof import('../../src/core/delivery/marks').writeAnswerMarks
  let readDeliveryMarks: typeof import('../../src/core/delivery/marks').readDeliveryMarks
  let serial = 0

  beforeEach(async () => {
    serial = 0
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-answer-groups-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'),
      ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - app.target.example', '  excludeTargets: []'].join('\n'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    ingestEvent = (await import('../../src/core/ingest')).ingestEvent
    queryEvents = (await import('../../src/core/db/event-queries')).queryEvents
    buildExportPlan = (await import('../../src/core/export-planning')).buildExportPlan
    const marks = await import('../../src/core/delivery/marks')
    writeAnswerMarks = marks.writeAnswerMarks
    readDeliveryMarks = marks.readDeliveryMarks
    const { registerDataExportIpc } = await import('../../src/main/ipc/data-export')
    const { ExportPlanRegistry } = await import('../../src/core/export-plan')
    handlers = new Map()
    active = { id: 'eng-1', path: dir }
    clock = Date.now()
    registry = new ExportPlanRegistry({ now: () => clock })
    registerDataExportIpc(
      { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } } as never,
      { getActiveProject: () => active, getCurrentEngagementId: () => active?.id ?? null, getCurrentOperatorId: () => 'op-1' } as never,
      { planRegistry: registry }
    )
  })

  afterEach(() => {
    closeBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** One command's two rows, in a terminal, with no target. The text differs per
   *  call: the chained tier drops a row that repeats (subtype, command, terminal)
   *  within 2 s. */
  const pair = (program: string, terminal: string, cwd = '/work'): string[] => {
    const n = ++serial
    const text = `${program} /w${n}`
    const opts = { engagementId: 'eng-1', operatorId: 'op' }
    const start = ingestEvent('shell', {
      subtype: 'command_start', command: text, command_id: `c-${n}`, shell: 'zsh', terminalId: terminal, cwd
    }, opts)
    const end = ingestEvent('shell', {
      subtype: 'command_end', command: text, command_id: `c-${n}`, exit_code: 0, duration_sec: 1,
      shell: 'zsh', terminalId: terminal, cwd, completeness: 'complete', output_disposition: 'captured'
    }, opts)
    if (start === null || end === null) throw new Error('a command row was not written')
    return [start.id, end.id]
  }

  /** 3 `cd` pairs in t1, 2 in t2, 2 `ls` pairs in t1. */
  const seed = (): void => {
    for (let i = 0; i < 3; i++) pair('cd', 't1')
    for (let i = 0; i < 2; i++) pair('cd', 't2')
    for (let i = 0; i < 2; i++) pair('ls', 't1')
  }

  const project = (): never => ({ id: 'eng-1', path: dir }) as never
  const planOf = (splitGroups?: string[]): Plan => buildExportPlan(project(), { format: 'json' }, { splitGroups })
  const group = (plan: Plan, key: string) => {
    const found = plan.questions.find((q) => q.key === key)
    if (!found) throw new Error(`no group ${key} in ${plan.questions.map((q) => q.key).join(', ')}`)
    return found
  }
  const markRows = () => queryEvents({ agentType: 'system', limit: 1000 }).filter((e) => e.data.subtype === 'delivery_mark')

  it('the plan carries a group per program, with the rows asked about and how many terminals they come from', () => {
    seed()
    const plan = planOf()
    expect(plan.counts.unanswered).toBe(14)
    expect(plan.questions.map((q) => q.key)).toEqual(['cmd:cd', 'cmd:ls'])
    expect(group(plan, 'cmd:cd')).toMatchObject({ sessions: 2, hint: null })
    expect(group(plan, 'cmd:cd').ids).toHaveLength(10)
    expect(group(plan, 'cmd:ls')).toMatchObject({ sessions: 1 })
    expect(group(plan, 'cmd:ls').ids).toHaveLength(4)
  })

  it('creates a project exclusion from a group, audits the digest, and removes it without clearing old marks', () => {
    const ids = pair('cat', 't1')
    const plan = planOf()
    registry.put(plan)
    expect(call('delivery:answer', { planId: plan.id, key: 'cmd:cat /w1', decision: 'withhold', always: 'project' })).toEqual({ ok: true, marks: 1 })
    expect(markRows()[0].data).toMatchObject({
      reason: 'answer', selector: { ids: expect.arrayContaining(ids) }
    })
    const rule = (call('delivery:listRules') as Array<{ id: string }>)[0]
    expect(rule).toMatchObject({ action: 'withhold', scope: 'project', match: { kind: 'command', pattern: 'cat /w1', mode: 'purpose' } })
    expect(rule).not.toHaveProperty('salt')
    const history = () => queryEvents({ agentType: 'system', limit: -1 }).filter(event => event.data.subtype === 'delivery_rule')
    expect(history()[0].data).toMatchObject({ op: 'add', scope: 'project', match_mode: 'purpose', pattern_salted_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(history()[0].data).not.toHaveProperty('pattern')
    expect(history()[0].data).not.toHaveProperty('salt')
    const record = (command: string, id: string) => ingestEvent('shell', {
      subtype: 'command_start', command, command_id: id, cwd: '/', terminalId: 't1'
    }, who)!.id
    const same = record('cat -- ./w1', 'same-file')
    const other = record('cat /w2', 'other-file')
    const compound = record('cat /w1; date', 'compound')
    expect(call('delivery:activitySelection', 'eng-1', [same])).toMatchObject({ excluded: true })
    expect(call('delivery:activitySelection', 'eng-1', [other, compound])).toMatchObject({ excludedIds: [] })
    const next = planOf()
    registry.put(next)
    expect(call('delivery:answer', { planId: next.id, key: 'cmd:cat', decision: 'withhold', always: 'project' }))
      .toEqual({ ok: false, error: 'unsupported-rule' })
    expect(call('delivery:removeRule', rule.id, 'project')).toBe(true)
    expect(call('delivery:listRules')).toEqual([])
    expect(history().map(event => event.data.op)).toEqual(['remove', 'add'])
    expect(markRows()).toHaveLength(1)
  })

  it('uses stored directories and toggles the requested operations as one selection', () => {
    const cat = pair('cat', 't1')
    const ls = pair('ls', 't2', '/work/.')
    const other = pair('id', 't2', '/workbench')
    const selection = [cat[0], ls[1]]
    expect(call('delivery:activitySelection', 'eng-1', selection)).toEqual({
      excluded: false, excludedIds: [], ruleLocked: false, pathRule: true
    })
    expect(call('delivery:activitySelection', 'wrong-engagement', selection)).toBeNull()
    expect(call('delivery:changeActivitySelection', 'eng-1', [cat[0], other[0]], 'project')).toBe(false)
    expect(call('delivery:changeActivitySelection', 'eng-1', selection, 'toggle')).toBe(true)
    expect(planOf().counts.operatorExcluded).toBe(4)
    expect(call('delivery:changeActivitySelection', 'eng-1', selection, 'toggle')).toBe(true)
    expect(planOf().counts.operatorExcluded).toBe(0)
    expect(call('delivery:changeActivitySelection', 'eng-1', selection, 'project')).toBe(true)
    expect(call('delivery:listRules')).toMatchObject([{ action: 'withhold', scope: 'project', match: { kind: 'path', pattern: '/work' } }])
    expect(planOf().counts.operatorExcluded).toBe(4)
    const future = pair('head', 't2', '/work/child')
    expect(call('delivery:activitySelection', 'eng-1', [future[0]])).toMatchObject({
      excluded: true, excludedIds: [future[0]], ruleLocked: true, pathRule: true
    })
    const before = markRows().length
    expect(call('delivery:changeActivitySelection', 'eng-1', [future[0]], 'toggle')).toBe(false)
    expect(markRows()).toHaveLength(before)
    expect(call('delivery:activitySelection', 'eng-1', [other[0]])).toMatchObject({ excluded: false })
  })

  it('extends Activity actions using only stored operation and session identifiers', () => {
    const command = pair('cat', 'term-one')
    const other = pair('id', 'term-two')
    expect(call('delivery:activitySelection', 'eng-1', [command[0]])).toMatchObject({ command: true, terminalRange: { from: expect.any(Number) } })
    expect(call('delivery:changeActivitySelection', 'eng-1', [command[0], other[0]], 'command')).toBe(false)
    expect(call('delivery:changeActivitySelection', 'eng-1', [command[0]], 'terminalRange', 0)).toBe(false)
    expect(call('delivery:changeActivitySelection', 'eng-1', [command[0]], 'command')).toBe(true)
    expect(markRows()).toHaveLength(1)
    expect(markRows()[0].data.selector).toMatchObject({ t: 'command_id', commandId: expect.any(String) })
    expect(call('delivery:changeActivitySelection', 'eng-1', [command[0]], 'terminalRange', Date.now() + 10_000)).toBe(true)
    expect(markRows().find(row => (row.data.selector as { t: string }).t === 'terminal')?.data.selector)
      .toMatchObject({ terminalId: 'term-one', to: expect.any(Number) })
  })

  it('uses a stored AI session id and withholds its later messages', () => {
    const event = (session_id: string, content: string) => ingestEvent('agent', {
      subtype: 'user_message', agent: 'claude-code', session_id, content
    }, who)
    const message = event('conversation-a', 'first')
    expect(message).not.toBeNull()
    expect(call('delivery:activitySelection', 'eng-1', [message!.id])).toMatchObject({ aiSession: true, state: 'ask' })
    expect(call('delivery:changeActivitySelection', 'eng-1', [message!.id], 'aiSession')).toBe(true)
    const next = event('conversation-a', 'second')
    const other = event('conversation-b', 'unrelated')
    expect(call('delivery:activitySelection', 'eng-1', [next!.id])).toMatchObject({ state: 'operator-excluded' })
    expect(call('delivery:activitySelection', 'eng-1', [other!.id])).toMatchObject({ state: 'ask' })
  })

  it('a project with nothing unanswered has no groups', () => {
    expect(planOf().questions).toEqual([])
  })

  /** The inclusion rows, which are disjoint and add up to what was examined (FR-031, ruling 30). */
  const partition = (c: Plan['counts']): number =>
    c.inScope + c.deliveredByDecision + c.outOfScope + c.unanswered + c.operatorExcluded + c.cleared

  it('deliver writes one answer mark over the group, and the rows move from unanswered to Deliver, not to In scope', () => {
    seed()
    const before = planOf()
    const cd = group(before, 'cmd:cd').ids
    expect(partition(before.counts)).toBe(before.counts.examined)
    expect(before.counts.deliveredByDecision).toBe(0)

    expect(writeAnswerMarks(cd, 'deliver', who)).toBe(1)
    const rows = markRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].tier).toBe('chained')
    expect(rows[0].data).toMatchObject({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: cd } })
    expect(rows[0].data.selector).not.toHaveProperty('batch')

    const after = planOf()
    // US2 (c): Unanswered falls by the group's size, Deliver rises by the same
    // number, and Excluded and Out of scope do not move.
    expect(after.counts.unanswered).toBe(before.counts.unanswered - cd.length)
    expect(after.counts.deliveredByDecision).toBe(before.counts.deliveredByDecision + cd.length)
    expect(after.counts.operatorExcluded).toBe(before.counts.operatorExcluded)
    expect(after.counts.outOfScope).toBe(before.counts.outOfScope)
    // The mark is a chained `system` row of the project, delivered in scope with
    // the rows it answers for: one more row examined, and the one row In scope
    // gains. The answered rows themselves are not In scope.
    expect(after.selectedEventIds).toContain(rows[0].id)
    expect(after.counts.examined).toBe(before.counts.examined + 1)
    expect(after.counts.inScope).toBe(before.counts.inScope + 1)
    expect(partition(after.counts)).toBe(after.counts.examined)
    for (const id of cd) expect(after.selectedEventIds).toContain(id)
    expect(after.questions.map((q) => q.key)).toEqual(['cmd:ls'])
  })

  it('not delivering the other group raises the excluded count by its rows, and moves neither In scope nor Deliver', () => {
    seed()
    const before = planOf()
    const ls = group(before, 'cmd:ls').ids
    expect(writeAnswerMarks(ls, 'withhold', who)).toBe(1)
    const after = planOf()
    expect(after.counts.operatorExcluded).toBe(before.counts.operatorExcluded + ls.length)
    expect(after.counts.unanswered).toBe(before.counts.unanswered - ls.length)
    expect(after.counts.deliveredByDecision).toBe(before.counts.deliveredByDecision)
    // The one row In scope gains is the withhold mark's own, as above.
    expect(after.counts.inScope).toBe(before.counts.inScope + 1)
    expect(partition(after.counts)).toBe(after.counts.examined)
    for (const id of ls) expect(after.selectedEventIds).not.toContain(id)
  })

  it('answering one group Deliver and the other not: each row stands in exactly one of the inclusion rows', () => {
    seed()
    const before = planOf()
    expect(writeAnswerMarks(group(before, 'cmd:cd').ids, 'deliver', who)).toBe(1)
    const middle = planOf()
    expect(writeAnswerMarks(group(middle, 'cmd:ls').ids, 'withhold', who)).toBe(1)
    const after = planOf()
    expect(after.counts.unanswered).toBe(0)
    expect(after.counts.deliveredByDecision).toBe(10)
    expect(after.counts.operatorExcluded).toBe(before.counts.operatorExcluded + 4)
    expect(partition(after.counts)).toBe(after.counts.examined)
  })

  it('a command recorded after the answer is asked about again, and only that one', () => {
    seed()
    expect(writeAnswerMarks(group(planOf(), 'cmd:cd').ids, 'deliver', who)).toBe(1)
    const fresh = pair('cd', 't1')
    const plan = planOf()
    expect([...group(plan, 'cmd:cd').ids].sort()).toEqual([...fresh].sort())
  })

  it('splitting a group by terminal gives one group per terminal and leaves the others alone', () => {
    seed()
    const plan = planOf(['cmd:cd'])
    // The split is how the groups are put, not part of the request the
    // manifest carries.
    expect(Object.keys(plan.request)).not.toContain('splitGroups')
    expect(JSON.stringify(plan.request)).not.toContain('cmd:cd')
    expect(plan.questions.map((q) => [q.key, q.ids.length, q.sessions]))
      .toEqual([['cmd:cd@t1', 6, 1], ['cmd:cd@t2', 4, 1], ['cmd:ls', 4, 1]])
  })

  it('more than 5000 ids are split into marks that share one batch, in the order given', () => {
    const ids = Array.from({ length: 5001 }, (_, n) => `synthetic-${String(n).padStart(5, '0')}`)
    expect(writeAnswerMarks(ids, 'deliver', who)).toBe(2)
    const marks = readDeliveryMarks()
    expect(marks).toHaveLength(2)
    const selectors = marks.map((m) => {
      if (!m.understood || m.mark.selector.t !== 'ids') throw new Error('not an ids mark')
      expect(m.mark).toMatchObject({ decision: 'deliver', reason: 'answer' })
      return m.mark.selector
    })
    expect(selectors[0].batch).toEqual(expect.any(String))
    expect(selectors[1].batch).toBe(selectors[0].batch)
    expect(selectors.flatMap((s) => s.ids)).toEqual(ids)
    expect(selectors.map((s) => s.ids.length)).toEqual([5000, 1])
  })

  it('a refused write keeps no mark and answers null', () => {
    const ids = Array.from({ length: 5001 }, (_, n) => `synthetic-${n}`)
    expect(writeAnswerMarks(ids, 'deliver', { engagementId: 'other-project', operatorId: 'op-1' })).toBeNull()
    expect(markRows()).toHaveLength(0)
    expect(writeAnswerMarks([], 'deliver', who)).toBeNull()
  })

  describe('delivery:answer', () => {
    const resolve = async (request: object = { format: 'json', subset: { kind: 'all' } }, options?: object) => {
      const resolved = await call('data:resolveExportPlan', request, options) as
        { ok: boolean; error?: string; plan?: { id: string; questions: Array<Record<string, unknown>>; counts: { unanswered: number } } }
      if (!resolved.ok || !resolved.plan) throw new Error(`the plan was not resolved: ${resolved.error}`)
      return resolved.plan
    }

    it('the preview names each group and leaves its ids behind', async () => {
      seed()
      const plan = await resolve()
      expect(plan.questions).toEqual([
        { key: 'cmd:cd', count: 10, sessions: 2, hint: null, rulePattern: 'cd' },
        { key: 'cmd:ls', count: 4, sessions: 1, hint: null, rulePattern: 'ls' }
      ])
    })

    it('takes the split as an option of the resolve and ignores one that is not a string list', async () => {
      seed()
      const split = await resolve({ format: 'json', subset: { kind: 'all' } }, { splitGroups: ['cmd:cd'] })
      expect(split.questions.map((q) => q.key)).toEqual(['cmd:cd@t1', 'cmd:cd@t2', 'cmd:ls'])
      const bad = await resolve({ format: 'json', subset: { kind: 'all' } }, { splitGroups: [7] })
      expect(bad.questions.map((q) => q.key)).toEqual(['cmd:cd', 'cmd:ls'])
    })

    it('refuses what is not a plan, a group and a decision', async () => {
      seed()
      const plan = await resolve()
      const invalid = { ok: false, error: 'invalid-request' }
      expect(call('delivery:answer', undefined)).toEqual(invalid)
      expect(call('delivery:answer', { planId: 7, key: 'cmd:cd', decision: 'deliver' })).toEqual(invalid)
      expect(call('delivery:answer', { planId: plan.id, key: 7, decision: 'deliver' })).toEqual(invalid)
      expect(call('delivery:answer', { planId: plan.id, key: 'cmd:cd', decision: 'clear' })).toEqual(invalid)
      expect(call('delivery:answer', { planId: 'no-such-plan', key: 'cmd:cd', decision: 'deliver' })).toEqual({ ok: false, error: 'plan-not-found' })
      expect(call('delivery:answer', { planId: plan.id, key: 'cmd:rm', decision: 'deliver' })).toEqual({ ok: false, error: 'unknown-group' })
      expect(markRows()).toHaveLength(0)
    })

    it('refuses a plan another project holds and a plan that was already used', async () => {
      seed()
      const plan = await resolve()
      active = { id: 'other', path: dir }
      expect(call('delivery:answer', { planId: plan.id, key: 'cmd:cd', decision: 'deliver' })).toEqual({ ok: false, error: 'project-changed' })
      active = { id: 'eng-1', path: dir }
      expect(registry.claim(plan.id, 'eng-1').ok).toBe(true)
      expect(call('delivery:answer', { planId: plan.id, key: 'cmd:cd', decision: 'deliver' })).toEqual({ ok: false, error: 'plan-already-used' })
      expect(markRows()).toHaveLength(0)
    })

    it('refuses an expired plan', async () => {
      seed()
      const plan = await resolve()
      clock += 16 * 60_000
      expect(call('delivery:answer', { planId: plan.id, key: 'cmd:cd', decision: 'deliver' })).toEqual({ ok: false, error: 'plan-expired' })
      expect(markRows()).toHaveLength(0)
    })

    it('writes the mark, leaves the plan unspent, and the next plan no longer asks the group', async () => {
      seed()
      const plan = await resolve()
      expect(call('delivery:answer', { planId: plan.id, key: 'cmd:cd', decision: 'deliver' })).toEqual({ ok: true, marks: 1 })
      expect(markRows()).toHaveLength(1)
      // Not claimed: the registry's own checks still pass for this id.
      expect(registry.peek(plan.id, 'eng-1').ok).toBe(true)
      // The plan is stale now, so it cannot be executed.
      const executed = await call('data:executeExportPlan', { planId: plan.id }) as { ok: boolean; error?: string }
      expect(executed).toMatchObject({ ok: false, error: 'policy-changed' })

      const next = await resolve()
      expect(next.questions.map((q) => q.key)).toEqual(['cmd:ls'])
      expect(next.counts.unanswered).toBe(4)
    })
  })

  // The view of an activity or a session takes its own snapshot when the list is
  // drawn. A plan over it reads the marks at the plan's own position, not at the
  // view's, so an answer written after the list was drawn is seen (the packaged
  // export's second export asked the same question for 30 s).
  describe('a plan over an activity or a session subset sees an answer written after the view', () => {
    type Resolved = { ok: boolean; error?: string; plan?: { id: string; questions: Array<{ key: string; count: number }>; counts: { unanswered: number; operatorExcluded: number } } }

    /** The subset as the renderer builds it: the snapshot of the activity page it was drawn from. */
    const subsetOf = async (kind: 'activity' | 'session', anchorEventId: string) => {
      const { queryActivityPage } = await import('../../src/core/db/activity-queries')
      const { parseQuery } = await import('../../src/core/query/contract')
      const parsed = parseQuery('')
      if (!parsed.ok) throw new Error('query')
      const page = queryActivityPage({ projectId: 'eng-1', parsed: parsed.parsed })
      return { kind, projectId: 'eng-1', anchorEventId, snapshot: page.snapshot }
    }
    const resolveSubset = async (subset: object): Promise<NonNullable<Resolved['plan']>> => {
      const r = await call('data:resolveExportPlan', { format: 'json', subset }) as Resolved
      if (!r.ok || !r.plan) throw new Error(`the plan was not resolved: ${r.error}`)
      return r.plan
    }

    it('a session: the answered group is gone from the next plan, which then executes', async () => {
      seed()
      const [anchor] = pair('cd', 't3')
      const subset = await subsetOf('session', anchor)
      const before = await resolveSubset(subset)
      expect(before.counts.unanswered).toBe(2)
      expect(before.questions.map((q) => q.key)).toEqual(['cmd:cd'])

      expect(call('delivery:answer', { planId: before.id, key: 'cmd:cd', decision: 'deliver' })).toEqual({ ok: true, marks: 1 })

      const after = await resolveSubset(subset)
      expect(after.questions).toEqual([])
      expect(after.counts.unanswered).toBe(0)
      const done = await call('data:executeExportPlan', { planId: after.id }) as { ok: boolean; error?: string }
      expect(done).toMatchObject({ ok: true })
    })

    it('an activity: the answered group is gone from the next plan, which then executes', async () => {
      seed()
      const [anchor] = pair('cd', 't3')
      const subset = await subsetOf('activity', anchor)
      const before = await resolveSubset(subset)
      expect(before.counts.unanswered).toBe(2)

      expect(call('delivery:answer', { planId: before.id, key: 'cmd:cd', decision: 'deliver' })).toEqual({ ok: true, marks: 1 })

      const after = await resolveSubset(subset)
      expect(after.questions).toEqual([])
      expect(after.counts.unanswered).toBe(0)
      const done = await call('data:executeExportPlan', { planId: after.id }) as { ok: boolean; error?: string }
      expect(done).toMatchObject({ ok: true })
    })

    it('a row withheld after the view shows as excluded in a session plan', async () => {
      seed()
      const [anchor, end] = pair('cd', 't3')
      const subset = await subsetOf('session', anchor)
      expect((await resolveSubset(subset)).counts.operatorExcluded).toBe(0)
      expect(call('delivery:setExcluded', end, true)).toBe(true)
      const after = await resolveSubset(subset)
      expect(after.counts.operatorExcluded).toBe(2)
      expect(after.counts.unanswered).toBe(0)
    })
  })
})
