// Spec 077 T013 (a) — `judgingRow`: the fields of a stored row the judging code
// reads, and nothing else.
//
// `deliver`'s snapshot holds every row of the project, so it holds rows cut down
// to what judges them. That is only safe if nothing that judges a row reads a
// field the cut row does not carry: a missing field does not throw, it changes
// an answer, and a row that should be withheld leaves. `src/core/delivery/`
// cannot read another key (the compiler says so), but `activity-projection.ts`
// and `operation-pair-key.ts` take `Record<string, unknown>` and read `data`
// untyped. This file is the guard for those two.
//
// Rows are the real ones from `test/kinds/examples.ts`, each also in two
// decorated copies, so the comparison covers every kind a writer writes today
// rather than a handful of hand-built shapes. Nothing here opens a database.

import { describe, expect, it } from 'vitest'
import { isDeepStrictEqual as isDeepEqual } from 'node:util'
import { EXAMPLES } from '../kinds/examples'
import type { RedLogEvent } from '../../src/core/db/event-types'
import type { ScopePolicy } from '../../src/core/scope-evaluator'
import { activityClassification, activityKey, isScopeVerdict, operationKey } from '../../src/core/activity-projection'
import { judgingRow, type JudgingRow } from '../../src/core/delivery/judging-row'
import { resolveRules } from '../../src/core/delivery/rules'
import { deliver, type Stub } from '../../src/core/delivery/deliver'
import { compileSelector, isDeliveryMark, isMarkerOrSystem, parseMark, type Selector } from '../../src/core/delivery/selectors'
import { classifyTarget, determinedTarget, isDerivedRow } from '../../src/core/delivery/target'

/** The keys, written out. A change to the list shows in this diff. */
const KEYS = [
  '_causes', '_ingest', 'agent', 'command', 'command_id', 'cwd', 'flow_id', 'server_addr', 'server_addr_via', 'session_id',
  'shell', 'source', 'subtype', 'target_name', 'terminalId', 'tool_use_id', 'transcript_uuid'
]

const TARGET = '10.0.0.5'
const SCOPED: ScopePolicy = { targets: [TARGET], excludeTargets: [] }
const EXCLUDED: ScopePolicy = { targets: [], excludeTargets: [TARGET] }
const EMPTY: ScopePolicy = { targets: [], excludeTargets: [] }

/** One example row, then its two decorated copies. */
function rowsOf(): RedLogEvent[] {
  const out: RedLogEvent[] = []
  const first = EXAMPLES[0].row
  for (const ex of EXAMPLES) {
    const base = ex.row
    out.push(base)
    out.push({
      ...base,
      id: `${base.id}#explicit`,
      targetId: TARGET,
      data: { ...base.data, _ingest: { producer: 'in-process', target_via: 'explicit' } }
    })
    out.push({
      ...base,
      id: `${base.id}#derived`,
      data: {
        ...base.data,
        _ingest: { producer: 'derived', target_via: 'command' },
        _causes: [first.id]
      }
    })
  }
  // Three rows the examples do not hold, each on a branch one of the twelve
  // keys decides. The first two are shapes a writer in this repository writes
  // today. The third is not, and its paragraph says so.
  //
  // `shell`: the POSIX shell adapter's `command_start` (hooks/shell-common.sh,
  // `_redlog_build_payload_fast`) carries `shell`, `command_id` and, when the
  // terminal is RedLog's own, `terminalId`. `sourceSessionKey`
  // (operation-pair-key.ts) reads `shell` as the source and `terminalId` as the
  // session; with both present `operationPairKey` is a pair and `activityKey`'s
  // `command` arm (activity-projection.ts) is taken. Without `shell` the source
  // is not a string, the key is null and the row is an `event`.
  //
  // `transcript_uuid`: the transcript tailer (src/main/services/tailer-host.ts)
  // writes `transcript_uuid` on every turn, and `activityKey`'s `message` arm
  // (activity-projection.ts) reads it: without it a `user_message` is an
  // `event`.
  //
  // `source`: part of the `http` Activity key (activity-projection.ts,
  // `activityKey`'s `http` arm), so two exchanges with the same `flow_id` from
  // two sources are two Activities. No writer in this repository puts `source`
  // on an HTTP row today (hooks/mitmproxy-addon.py sets it on `capture_gap`
  // only), so this row is hand-built for that branch: it is the shape of a row
  // another producer may send through the API, and the judging code reads the
  // key whenever a row carries it. The key stays in the list for that reason
  // (the coordinator's decision, 2026-12-04).
  const envelope = EXAMPLES[0].row
  out.push({
    ...envelope,
    id: 'writer-shell-start',
    agentType: 'shell',
    timestamp: 1_700_000_900_000,
    data: { subtype: 'command_start', command: 'nmap -sV 10.0.0.5', command_id: 'cmd-w1', shell: 'zsh', cwd: '/work', source: 'builtin-terminal', terminalId: 't-w1' }
  })
  out.push({
    ...envelope,
    id: 'writer-tailer-message',
    agentType: 'agent',
    timestamp: 1_700_000_901_000,
    data: { subtype: 'user_message', agent: 'claude-code', session_id: 's-1', transcript_uuid: 'tr-1', preview: 'run the scan' }
  })
  out.push({
    ...envelope,
    id: 'producer-http-with-source',
    agentType: 'scanner',
    timestamp: 1_700_000_902_000,
    data: { subtype: 'http_request_start', flow_id: 'f-src', source: 'other-proxy', method: 'GET', url: 'https://10.0.0.5/', host: '10.0.0.5' }
  })
  out.push({
    ...envelope, id: 'direct-http', agentType: 'scanner', targetId: TARGET,
    data: { subtype: 'http_response', flow_id: 'direct', server_addr: TARGET,
      server_addr_via: 'direct', target_name: 'example.test', _ingest: { producer: 'mitm', target_via: 'explicit' } }
  })
  return out
}

const ROWS = rowsOf()
const byId = new Map(ROWS.map((r) => [r.id, r]))
const sourceOf = (id: string): JudgingRow | undefined => byId.get(id)

/** A selector of each `t`, built from the row's own fields, with a fixed
 *  placeholder where the row does not carry the field. */
function selectorsOf(row: RedLogEvent): Selector[] {
  const d = row.data
  const stamp = d._ingest
  const producer = stamp && typeof stamp === 'object' && !Array.isArray(stamp)
    ? (stamp as Record<string, unknown>).producer : undefined
  return [
    { t: 'ids', ids: [row.id] },
    { t: 'command_id', commandId: typeof d.command_id === 'string' ? d.command_id : 'cmd-placeholder' },
    { t: 'terminal', terminalId: typeof d.terminalId === 'string' ? d.terminalId : 't-placeholder', from: 0, to: null },
    // The same two selectors with the row's own instant as their window.
    // `insideBounds` is inclusive at both ends, so the whole row is inside and a
    // row whose `timestamp` were 0 is outside: this is what makes `timestamp`
    // part of the comparison.
    { t: 'terminal', terminalId: typeof d.terminalId === 'string' ? d.terminalId : 't-placeholder', from: row.timestamp, to: row.timestamp },
    { t: 'ai_session', sessionId: typeof d.session_id === 'string' ? d.session_id : 's-placeholder' },
    { t: 'flow_ids', flowIds: [typeof d.flow_id === 'string' ? d.flow_id : 'f-placeholder'] },
    { t: 'producer', producer: typeof producer === 'string' ? producer : 'in-process', from: 0, to: null },
    { t: 'producer', producer: typeof producer === 'string' ? producer : 'in-process', from: row.timestamp, to: row.timestamp },
    { t: 'host', hostSaltedSha256: 'a'.repeat(64) }
  ]
}

/** Every answer the judging code gives about a row, in a fixed order. The
 *  selectors are built from the whole row and passed in, so a cut row and the
 *  whole row are asked the same questions. */
function answersOf(row: JudgingRow, selectors: Selector[]): unknown[] {
  return [
    operationKey(row),
    activityKey(row),
    activityClassification(row).provider,
    isMarkerOrSystem(row),
    isDeliveryMark(row),
    isScopeVerdict(row),
    isDerivedRow(row),
    determinedTarget(row, sourceOf),
    classifyTarget(row, SCOPED, sourceOf),
    classifyTarget(row, EXCLUDED, sourceOf),
    classifyTarget(row, EMPTY, sourceOf),
    classifyTarget(row, { targets: [TARGET, 'other.test'], excludeTargets: [] }, sourceOf),
    ...selectors.map((selector) => compileSelector(selector)(row))
  ]
}

describe('the key list is pinned', () => {
  it('copies exactly the listed keys, whatever else the row carries', () => {
    const row: RedLogEvent = {
      ...EXAMPLES[0].row,
      id: 'pinned',
      data: {
        subtype: 'command_end', command_id: 'c-1', tool_use_id: 'tu-1', agent: 'claude-code',
        shell: 'zsh', session_id: 's-1', terminalId: 't-1', flow_id: 'f-1', source: 'mitmproxy',
        transcript_uuid: 'tr-1', _ingest: { producer: 'in-process', target_via: 'explicit' },
        _causes: ['e-1'], target_name: 'example.test', server_addr: TARGET, server_addr_via: 'direct',
        // Not read by the judging code, and not carried.
        command: 'nmap -sV', stdout: 'out', url: 'https://t.test/', tool_name: 'Bash',
        distance: 'in_scope', cwd: '/work'
      }
    }
    expect(Object.keys(judgingRow(row).data).sort()).toEqual(KEYS)
  })
})

describe('a judging row answers exactly as the whole row does', () => {
  it('for every function the judging code asks, on every kind a writer writes', () => {
    const covered = { ids: 0, command_id: 0, terminal: 0, ai_session: 0, flow_ids: 0, producer: 0 }
    const relations = { 'in-scope': 0, 'out-of-scope': 0, unconfirmed: 0, 'no-target': 0 }

    for (const row of ROWS) {
      const selectors = selectorsOf(row)
      const cut = judgingRow(row)
      const wholeAnswers = answersOf(row, selectors)
      const cutAnswers = answersOf(cut, selectors)
      // The same list of answers as `answersOf`, written once: the names here
      // are for the failure message, and the values come from the helper.
      const names = ['operationKey', 'activityKey', 'provider', 'isMarkerOrSystem', 'isDeliveryMark',
        'isScopeVerdict', 'isDerivedRow', 'determinedTarget', 'classifyTarget scoped', 'classifyTarget excluded',
        'classifyTarget empty', 'classifyTarget dual-scope', ...selectors.map((selector) => `selector ${selector.t}`)]
      expect(wholeAnswers.length).toBe(names.length)
      wholeAnswers.forEach((whole, i) => {
        expect(cutAnswers[i], `${row.id}: ${names[i]}`).toEqual(whole)
      })
      for (const scope of [SCOPED, EXCLUDED, EMPTY]) {
        relations[classifyTarget(row, scope, sourceOf).relation] += 1
      }
      selectors.forEach((selector, i) => {
        if (wholeAnswers[12 + i] === 'covers' && selector.t !== 'host') covered[selector.t] += 1
      })
    }

    // The comparison above proves nothing if every answer is "does not cover" or
    // "no target": each of the six field selectors covers at least one row, and
    // every scope relation is answered at least once.
    for (const [t, n] of Object.entries(covered)) expect(n, `${t} covered no row`).toBeGreaterThan(0)
    expect(relations['in-scope'], 'no row was in scope').toBeGreaterThan(0)
    expect(relations['out-of-scope'], 'no row was out of scope').toBeGreaterThan(0)
    expect(relations['unconfirmed'], 'no row was unconfirmed').toBeGreaterThan(0)
    expect(relations['no-target'], 'no row had no target').toBeGreaterThan(0)
  })
})

describe('every listed key is needed', () => {
  // For each key at least one row of `ROWS` gets a different
  // answer without it. If a key ever stops deciding any answer, either a row
  // is missing from `ROWS` or the key no longer belongs in `judging-row.ts`.
  it.each(KEYS.filter(key => key !== 'command' && key !== 'cwd'))('without %s some row gets a different answer', (key) => {
    let different = 0
    for (const row of ROWS) {
      const selectors = selectorsOf(row)
      const cut = judgingRow(row)
      const without = { ...cut, data: { ...cut.data } }
      delete without.data[key]
      if (!isDeepEqual(answersOf(without, selectors), answersOf(cut, selectors))) different += 1
    }
    expect(different, `no row's answer depends on ${key}`).toBeGreaterThan(0)
  })
})

it.each([
  ['command', { kind: 'command' as const, pattern: 'whoami' }],
  ['cwd', { kind: 'path' as const, pattern: '/work' }]
] as const)('needs the judging row’s %s when a delivery rule uses it', (key, match) => {
  const source: JudgingRow = {
    ...ROWS[0], createdAt: 20, agentType: 'shell',
    data: { subtype: 'command_start', command: 'whoami', cwd: '/work' }
  }
  const cut = judgingRow(source)
  const rules = { project: [{ id: 'test', action: 'withhold' as const, match, since: 10 }], machine: [] }
  expect(resolveRules(rules, EMPTY, [cut])(cut.id)?.state).toBe('withhold')
  delete cut.data[key]
  expect(resolveRules(rules, EMPTY, [cut])(cut.id)).toBeUndefined()
})

describe('what the two shared files read', () => {
  // Measured 2026-12-04 over every example row: the ten keys of the twelve that
  // `activity-projection.ts` and `operation-pair-key.ts` read, plus the two
  // below. The twelve are the list `judging-row.ts` cuts a row down to; these
  // two are not in it, and this case is why they do not have to be.
  const READ = [
    'agent', 'command_id', 'distance', 'flow_id', 'session_id', 'shell',
    'source', 'subtype', 'terminalId', 'tool_name', 'tool_use_id', 'transcript_uuid'
  ]

  it('is the ten shared keys plus tool_name and distance, and nothing else', () => {
    const seen = new Set<string>()
    for (const ex of EXAMPLES) {
      const data = new Proxy(ex.row.data, {
        get(target, key, receiver) {
          if (typeof key === 'string') seen.add(key)
          return Reflect.get(target, key, receiver)
        }
      })
      const row = { ...ex.row, data } as RedLogEvent
      activityKey(row)
      operationKey(row)
      activityClassification(row)
      isScopeVerdict(row)
    }
    // `tool_name` decides `activityClassification().toolAction` and `distance`
    // decides its `action`; no delivery code reads either answer, so neither key
    // is in `judging-row.ts`. If this list ever grows, a delivery answer may
    // depend on a field a judging row does not carry.
    expect([...seen].sort()).toEqual(READ)
  })
})

describe('the same stream out of `deliver`', () => {
  const mark = (order: number, decision: 'withhold' | 'deliver' | 'clear', selector: Selector) =>
    ({ understood: true, mark: { order, decision, reason: 'operator-excluded' as const, selector } }) as const

  /** One mark of each selector type, `withhold`, over a row that carries the
   *  field it names. Each is checked to cover that row below, so a selector
   *  that silently covers nothing cannot make the comparison vacuous. */
  const everySelector = (): Selector[] => {
    const SHELL_COMMANDS = new Set(['command_start', 'command_end', 'command_output', 'command'])
    const command = ROWS.find((r) => r.agentType === 'shell' && SHELL_COMMANDS.has(String(r.data.subtype))
      && typeof r.data.command_id === 'string')!
    const terminal = ROWS.find((r) => r.agentType === 'shell' && typeof r.data.terminalId === 'string')!
    const session = ROWS.find((r) => r.agentType === 'agent' && typeof r.data.agent === 'string'
      && typeof r.data.session_id === 'string')!
    const flow = ROWS.find((r) => r.agentType === 'scanner' && typeof r.data.flow_id === 'string')!
    const producer = ROWS.find((r) => {
      const stamp = r.data._ingest
      return stamp !== null && typeof stamp === 'object' && (stamp as Record<string, unknown>).producer === 'in-process'
    })!
    const stamp = producer.data._ingest as Record<string, unknown>
    return [
      { t: 'ids', ids: [command.id] },
      { t: 'command_id', commandId: command.data.command_id as string },
      { t: 'terminal', terminalId: terminal.data.terminalId as string, from: 0, to: null },
      { t: 'ai_session', sessionId: session.data.session_id as string },
      { t: 'flow_ids', flowIds: [flow.data.flow_id as string] },
      { t: 'producer', producer: stamp.producer as string, from: 0, to: null },
      { t: 'host', hostSaltedSha256: 'a'.repeat(64) }
    ]
  }

  it('the selectors it uses cover the rows they were built from', () => {
    const selectors = everySelector()
    for (const selector of selectors) {
      const answers = ROWS.map((r) => compileSelector(selector)(r))
      // `host` is the one this slice cannot resolve: every row it might be about
      // is `cannot-tell`, which is the answer the comparison must also match.
      expect(answers, `selector ${selector.t} covered nothing`).toContain(selector.t === 'host' ? 'cannot-tell' : 'covers')
    }
  })

  const cases: Array<[string, () => ReturnType<typeof mark>[]]> = [
    ['no marks', () => []],
    ...everySelector().map((selector, i): [string, () => ReturnType<typeof mark>[]] =>
      [`one ${selector.t} mark`, () => [mark(0, 'withhold', selector)]]),
    ['a deliver mark', () => [mark(0, 'deliver', { t: 'ids', ids: [ROWS[0].id] })]],
    ['a withhold followed by a clear', () => [
      mark(0, 'withhold', { t: 'ids', ids: [ROWS[0].id] }),
      mark(1, 'clear', { t: 'ids', ids: [ROWS[0].id] })
    ]],
    ['a mark that is not understood', () => [
      parseMark({ v: 2, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [ROWS[0].id] } }, 0)
    ]],
    ['all of them together', () => {
      // The two marks that reach every operation come first, so the marks after
      // them answer for the operations they touch. `host` is `cannot-tell` on
      // every row (this slice cannot resolve it), and an unreadable mark may
      // cover anything: both leave an operation they alone reach as `ask`, which
      // leaves `unanswered`. The six field selectors after them withhold the
      // operations they name, which leaves `operator-excluded`.
      const all = everySelector()
      const host = all[all.length - 1]
      const fields = all.slice(0, -1)
      return [
        mark(0, 'withhold', host),
        parseMark({ v: 2, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [ROWS[1].id] } }, 1),
        ...fields.map((selector, i) => mark(i + 2, 'withhold', selector)),
        mark(90, 'deliver', { t: 'ids', ids: [ROWS[0].id] })
      ]
    }]
  ]

  it.each(cases)('is the same with %s, either way round the scope', (_name, marks) => {
    for (const includeOutOfScope of [false, true]) {
      const req = (snapshot: readonly JudgingRow[]) => ({
        rows: ROWS,
        snapshot,
        marks: marks(),
        scope: SCOPED,
        includeOutOfScope,
        isCleared: () => false,
        replacementsOf: () => ({})
      })
      const whole = [...deliver(req(ROWS))]
      const cut = [...deliver(req(ROWS.map(judgingRow)))]
      expect(cut).toEqual(whole)
    }
  })

  it('is not an empty comparison: the marks together withhold and leave rows unanswered', () => {
    const marks = cases[cases.length - 1][1]()
    const items = [...deliver({
      rows: ROWS,
      snapshot: ROWS.map(judgingRow),
      marks,
      scope: SCOPED,
      includeOutOfScope: false,
      isCleared: () => false,
      replacementsOf: () => ({})
    })]
    const stubs = items.filter((i): i is Stub => i.kind === 'stub')
    expect(stubs.some((s) => s.withheld === 'operator-excluded')).toBe(true)
    expect(stubs.some((s) => s.withheld === 'unanswered')).toBe(true)
  })
})

describe('`judgingRow` itself', () => {
  it('returns a new data object and leaves the row it was given alone', () => {
    const row = ROWS[0]
    const before = structuredClone(row)
    const cut = judgingRow(row)
    expect(cut).not.toBe(row)
    expect(cut.data).not.toBe(row.data)
    expect(row).toEqual(before)
  })

  it('drops a megabyte of output to under a kilobyte of JSON', () => {
    const row: RedLogEvent = {
      ...EXAMPLES[0].row,
      id: 'big',
      data: { subtype: 'command_end', command_id: 'c-1', stdout: 'x'.repeat(1024 * 1024) }
    }
    const text = JSON.stringify(judgingRow(row))
    expect(text.length).toBeLessThan(1024)
  })
})
