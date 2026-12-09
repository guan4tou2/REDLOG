// Spec 077 T031 (FR-025, FR-026), plan D15 — `questionGroups`: how the rows that
// are `ask` are put to the operator.
//
// Every row is hand-built, so the file says what the function does without a
// database, a project or a clock. Which rows are `ask` is `state.ts`'s answer
// and is not re-tested here: with a scope that names no target, a row with a
// determined target is asked about, and with any scope a row with no determined
// target is.
//
// Not covered, because nothing can produce them yet: the `rule:`, `remote:` and
// `conflict:` keys (see the header of `groups.ts`).

import { describe, expect, it } from 'vitest'
import { deliver, type DeliverableRow, type DeliveryRequest, type DeliverySummary } from '../../src/core/delivery/deliver'
import { questionGroups, type QuestionGroup } from '../../src/core/delivery/groups'
import { parseMark, type ParsedMark } from '../../src/core/delivery/selectors'
import { operationKey } from '../../src/core/activity-projection'
import type { EventTier } from '../../src/core/db/event-types'
import type { ScopePolicy } from '../../src/core/scope-evaluator'

const ENG = 'eng-1'
const CAP = 'cap-1'
const T0 = Date.UTC(2026, 11, 4, 9, 0, 0)

const IN = '10.0.0.5'
const IN2 = '10.0.0.6'
const OUTSIDE = '10.9.9.9'

/** No allow-list: a row with a determined target is `unconfirmed`, so asked about. */
const NO_SCOPE: ScopePolicy = { targets: [], excludeTargets: [] }
/** Two allow-listed addresses. A row on one of them is delivered. */
const SCOPED: ScopePolicy = { targets: [IN, IN2], excludeTargets: [] }

// ── Row builders ───────────────────────────────────────────────────────────

interface RowInit {
  id: string
  agentType?: string
  targetId?: string | null
  via?: string | null
  data?: Record<string, unknown>
  timestamp?: number
  tier?: EventTier
}

const row = (init: RowInit): DeliverableRow => {
  const { id, agentType = 'shell', targetId = null, via = targetId ? 'extracted' : 'none', data = {}, timestamp = T0, tier = 'chained' } = init
  return {
    id, timestamp, engagementId: ENG, sessionId: CAP, agentType, targetId, tier,
    hash: tier === 'chained' ? `h-${id}` : undefined,
    prevHash: tier === 'chained' ? `p-${id}` : null,
    data: { ...data, ...(via === null ? {} : { _ingest: { producer: 'in-process', target_via: via } }) }
  }
}

interface ShellInit { target?: string | null; terminal?: string | null; commandId?: string; timestamp?: number; tier?: EventTier; cwd?: string }

/** A `command_start`. `terminal: null` leaves the row with no `terminalId`. */
const shell = (id: string, command: string, init: ShellInit = {}): DeliverableRow => {
  const { target = null, terminal = 't1', commandId = `c-${id}`, timestamp, tier, cwd } = init
  return row({
    id, agentType: 'shell', targetId: target, timestamp, tier,
    data: { subtype: 'command_start', command, command_id: commandId, shell: 'zsh', cwd, ...(terminal === null ? {} : { terminalId: terminal }) }
  })
}

/** The output of a command: no `command`, no `terminalId`, the same `command_id`. */
const output = (id: string, commandId: string): DeliverableRow =>
  row({ id, agentType: 'shell', data: { subtype: 'command_output', command_id: commandId, shell: 'zsh' } })

/** An AI tool call or its result: one operation per `tool_use_id`. */
const tool = (id: string, toolUseId: string, session: string, subtype = 'tool_call', target: string | null = null): DeliverableRow =>
  row({
    id, agentType: 'agent', targetId: target,
    data: { subtype, tool_use_id: toolUseId, session_id: session, agent: 'claude-code', tool_name: 'Bash' }
  })

const dns = (id: string, target: string, tier?: EventTier): DeliverableRow =>
  row({ id, agentType: 'dns', targetId: target, tier, data: { subtype: 'dns_query' } })

// ── Request builders ───────────────────────────────────────────────────────

interface ReqOptions {
  snapshot?: readonly DeliverableRow[]
  marks?: readonly ParsedMark[]
  scope?: ScopePolicy
  cleared?: readonly string[]
}

const request = (rows: readonly DeliverableRow[], o: ReqOptions = {}): DeliveryRequest<DeliverableRow> => ({
  rows,
  snapshot: o.snapshot ?? rows,
  marks: o.marks ?? [],
  scope: o.scope ?? NO_SCOPE,
  includeOutOfScope: false,
  isCleared: (id) => (o.cleared ?? []).includes(id),
  replacementsOf: () => ({})
})

const groupsOf = (rows: readonly DeliverableRow[], o: ReqOptions = {}, split?: ReadonlySet<string>): QuestionGroup[] =>
  questionGroups(request(rows, o), split ? { split } : undefined)

const keys = (groups: readonly QuestionGroup[]): string[] => groups.map((g) => g.key)
const find = (groups: readonly QuestionGroup[], key: string): QuestionGroup => {
  const g = groups.find((x) => x.key === key)
  if (!g) throw new Error(`no group ${key}; have ${keys(groups).join(', ')}`)
  return g
}

const withhold = (order: number, ...named: string[]): ParsedMark =>
  parseMark({ v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: named } }, order)

// ── Keys ───────────────────────────────────────────────────────────────────

describe('the key of a group', () => {
  it('1: an AI tool call and its result are one group, by the AI session', () => {
    const groups = groupsOf([tool('a1', 'u1', 's1'), tool('a2', 'u1', 's1', 'tool_result')])
    expect(groups).toEqual([{ key: 'ai:s1', ids: ['a1', 'a2'], sessions: 1, hint: null }])
  })

  it('2: two AI sessions are two groups', () => {
    const groups = groupsOf([tool('a1', 'u1', 's1'), tool('a2', 'u2', 's2')])
    expect(keys(groups)).toEqual(['ai:s1', 'ai:s2'])
  })

  it('3: an AI row with a determined target is still `ai:`, not `host:`', () => {
    expect(keys(groupsOf([tool('a1', 'u1', 's1', 'tool_call', IN)]))).toEqual(['ai:s1'])
  })

  it('groups a direct HTTP name/address conflict with its earlier request', () => {
    const data = { flow_id: 'fixture-flow', target_name: 'blocked.example' }
    const req = row({ id: 'request', agentType: 'scanner', targetId: 'blocked.example',
      data: { ...data, subtype: 'http_request_start' } })
    const res = row({ id: 'response', agentType: 'scanner', targetId: 'blocked.example',
      data: { ...data, subtype: 'http_response', server_addr: IN, server_addr_via: 'direct' } })
    const scope = { targets: [IN], excludeTargets: ['blocked.example'] }
    expect(groupsOf([req, res], { scope })).toMatchObject([
      { key: `conflict:blocked.example|${IN}`, ids: ['request', 'response'] }
    ])
    expect(groupsOf([req, res], { scope, snapshot: [req, { ...res, sessionId: 'unrelated' }] }))
      .toMatchObject([{ ids: ['response'] }])
  })

  it('4: commands on one /24 are one `host:` group, another /24 is another', () => {
    const groups = groupsOf([
      shell('h1', 'nmap -sV x', { target: '10.0.0.5' }),
      shell('h2', 'nmap -sV x', { target: '10.0.0.77' }),
      shell('h3', 'nmap -sV x', { target: '10.0.1.5' })
    ])
    expect(keys(groups)).toEqual(['host:10.0.0.0/24', 'host:10.0.1.0/24'])
    expect(find(groups, 'host:10.0.0.0/24').ids).toEqual(['h1', 'h2'])
  })

  it('5: two names of one registrable domain are one `host:` group', () => {
    const groups = groupsOf([
      shell('h1', 'nmap -sV x', { target: 'dev.target.com' }),
      shell('h2', 'nmap -sV x', { target: 'www.target.com' })
    ])
    // Both ran on terminal t1, so the hint is that terminal's latest target (a tie, decided by id).
    expect(groups).toEqual([{ key: 'host:target.com', ids: ['h1', 'h2'], sessions: 1, hint: 'www.target.com' }])
  })

  it('6: a command\'s output row is in its command\'s group, for `host:` and for `cmd:`', () => {
    const groups = groupsOf([
      shell('h1', 'nmap -sV x', { target: IN, commandId: 'ch' }),
      output('h2', 'ch'),
      shell('m1', 'cd /tmp', { commandId: 'cm' }),
      output('m2', 'cm')
    ])
    expect(find(groups, 'host:10.0.0.0/24').ids).toEqual(['h1', 'h2'])
    expect(find(groups, 'cmd:cd').ids).toEqual(['m1', 'm2'])
  })

  it('7: the program is read past sudo, a path and an assignment', () => {
    const groups = groupsOf([
      shell('p1', 'cd /tmp'),
      shell('p2', 'sudo vim x'),
      shell('p3', '/usr/bin/ls -la'),
      shell('p4', 'FOO=1 make all')
    ])
    expect(keys(groups)).toEqual(['cmd:cd', 'cmd:ls', 'cmd:make', 'cmd:vim'])
  })

  it('8: a wrapper only `command-class.json` knows is read past', () => {
    expect(keys(groupsOf([shell('p1', 'proxychains nmap -sV x')]))).toEqual(['cmd:nmap'])
  })

  it('uses the file or Python module as the purpose and preserves operation membership', () => {
    const start = shell('a1', 'cat file.txt', { cwd: '/work' })
    const tail = output('a2', 'c-a1')
    const rows = [
      tail, start, shell('a3', 'cat ./file.txt', { cwd: '/other' }),
      shell('v1', 'vim ~/notes/todo.md'),
      shell('v2', 'vim "~/notes/todo.md"', { cwd: '/work' }),
      shell('v3', 'vim "會議 筆記.md"', { cwd: '/work' }),
      shell('p1', 'python3 -m http.server 8000'),
      shell('p2', 'python3 -m http.server 9000'),
      shell('p3', 'python3 script.py --dry-run', { cwd: '/work' })
    ]
    const groups = groupsOf(rows)
    expect(find(groups, 'cmd:cat /work/file.txt').ids).toEqual(['a2', 'a1'])
    expect(find(groups, 'cmd:cat /other/file.txt').ids).toEqual(['a3'])
    expect(find(groups, 'cmd:vim ~/notes/todo.md').ids).toEqual(['v1'])
    expect(find(groups, 'cmd:vim /work/~/notes/todo.md').ids).toEqual(['v2'])
    expect(find(groups, 'cmd:vim /work/會議 筆記.md').ids).toEqual(['v3'])
    expect(find(groups, 'cmd:python3 -m http.server').ids).toEqual(['p1', 'p2'])
    expect(find(groups, 'cmd:python3 /work/script.py').ids).toEqual(['p3'])
    expect(groupsOf([tail], { snapshot: rows })[0]).toMatchObject({ key: 'cmd:cat /work/file.txt', ids: ['a2'] })
  })

  it('leaves compound, interpolated and multi-file invocations in the program group', () => {
    const rows = ['cat /a; date', 'cat /a /b', 'cat "$FILE"', 'cat /a > /b'].map((command, i) => shell(`a${i}`, command))
    expect(groupsOf(rows)).toMatchObject([{ key: 'cmd:cat', ids: ['a0', 'a1', 'a2', 'a3'] }])
  })

  it('9: a line the tokenizer cannot read falls through to `kind:command`', () => {
    expect(keys(groupsOf([shell('p1', 'echo "unclosed')]))).toEqual(['kind:command'])
  })

  it('a program name that is quoted, expanded or escaped is not a key', () => {
    for (const line of ['"my prog" a', "'nmap' x", '$BIN -x', '`which nmap` x', 'a\\ b c']) {
      expect(keys(groupsOf([shell('p1', line)])), line).toEqual(['kind:command'])
    }
  })

  it('a wrapper with nothing after it has no program', () => {
    expect(keys(groupsOf([shell('p1', 'proxychains')]))).toEqual(['kind:command'])
    expect(keys(groupsOf([shell('p1', 'sudo proxychains')]))).toEqual(['kind:command'])
  })

  it('10: a screenshot with no target is `file:screenshot`', () => {
    const groups = groupsOf([row({ id: 'f1', agentType: 'screenshot', data: { subtype: 'screenshot' } })])
    expect(keys(groups)).toEqual(['file:screenshot'])
  })

  it('11: a network row with no target is `kind:network`', () => {
    expect(keys(groupsOf([row({ id: 'n1', agentType: 'dns', data: { subtype: 'dns_query' } })]))).toEqual(['kind:network'])
  })

  it('12: a row that is delivered or withheld is in no group', () => {
    const rows = [
      shell('d1', 'nmap -sV x', { target: IN, commandId: 'cd1' }),
      shell('w1', 'cd /tmp', { commandId: 'cw1' }),
      shell('a1', 'cd /tmp', { commandId: 'ca1' }),
      shell('a2', 'ls', { commandId: 'ca2' })
    ]
    const groups = groupsOf(rows, { scope: SCOPED, marks: [withhold(1, 'w1')] })
    expect(groups.flatMap((g) => g.ids).sort()).toEqual(['a1', 'a2'])
  })
})

// ── Group fields ───────────────────────────────────────────────────────────

describe('what a group carries', () => {
  it('13: `sessions` counts distinct terminals', () => {
    const groups = groupsOf([
      shell('p1', 'cd /tmp', { terminal: 't1' }),
      shell('p2', 'cd /tmp', { terminal: 't1' }),
      shell('p3', 'cd /tmp', { terminal: 't2' })
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ key: 'cmd:cd', sessions: 2 })
  })

  it('an operation whose first row has no terminal takes the terminal of a later row', () => {
    // Rows given newest first put an output before its command.
    const groups = groupsOf([output('o1', 'c9'), shell('s1', 'vim x', { terminal: 't1', commandId: 'c9' })])
    expect(groups).toEqual([{ key: 'cmd:vim', ids: ['o1', 's1'], sessions: 1, hint: null }])
  })

  it('14: the hint is the latest determined target on the terminal, and a tie is decided by id', () => {
    const ask = shell('p1', 'cd /tmp', { terminal: 't1' })
    const snapshot = [
      ask,
      shell('old', 'nmap x', { terminal: 't1', target: IN, timestamp: T0 }),
      shell('new', 'nmap x', { terminal: 't1', target: IN2, timestamp: T0 + 10 }),
      // newer, but on another terminal
      shell('other', 'nmap x', { terminal: 't2', target: OUTSIDE, timestamp: T0 + 20 }),
      // newest on t1, but with no determined target
      shell('bare', 'cd /', { terminal: 't1', timestamp: T0 + 30 })
    ]
    const [group] = groupsOf([ask], { snapshot, scope: SCOPED })
    expect(group.hint).toBe(IN2)

    const tied = [
      ask,
      shell('a-id', 'nmap x', { terminal: 't1', target: IN, timestamp: T0 + 5 }),
      shell('z-id', 'nmap x', { terminal: 't1', target: IN2, timestamp: T0 + 5 })
    ]
    expect(groupsOf([ask], { snapshot: tied, scope: SCOPED })[0].hint).toBe(IN2)
    expect(groupsOf([ask], { snapshot: [...tied].reverse(), scope: SCOPED })[0].hint).toBe(IN2)
  })

  it('15: no hint across two terminals, and none when the terminal has no determined target', () => {
    const t1 = shell('p1', 'cd /tmp', { terminal: 't1' })
    const t2 = shell('p2', 'cd /tmp', { terminal: 't2' })
    const targeted = shell('x1', 'nmap x', { terminal: 't1', target: IN })
    const across = groupsOf([t1, t2], { snapshot: [t1, t2, targeted], scope: SCOPED })
    expect(across[0]).toMatchObject({ key: 'cmd:cd', sessions: 2, hint: null })

    const alone = groupsOf([t2], { snapshot: [t2, targeted], scope: SCOPED })
    expect(alone[0]).toMatchObject({ sessions: 1, hint: null })
  })

  it('no hint when one operation of the group has no terminal', () => {
    const t1 = shell('p1', 'cd /tmp', { terminal: 't1' })
    const none = shell('p2', 'cd /tmp', { terminal: null })
    const targeted = shell('x1', 'nmap x', { terminal: 't1', target: IN })
    const [group] = groupsOf([t1, none], { snapshot: [t1, none, targeted], scope: SCOPED })
    expect(group).toMatchObject({ key: 'cmd:cd', sessions: 1, hint: null })
  })

  it('16: no row is compared for a hint when no group needs one (counted reads of `timestamp`)', () => {
    let reads = 0
    const counted = (r: DeliverableRow): DeliverableRow => {
      const ts = r.timestamp
      Object.defineProperty(r, 'timestamp', { get: () => { reads += 1; return ts }, enumerable: true })
      return r
    }
    const t1 = shell('p1', 'cd /tmp', { terminal: 't1' })
    const t2 = shell('p2', 'cd /tmp', { terminal: 't2' })
    // Only in the snapshot, so only a walk of it can read them.
    const extra = [
      counted(shell('x1', 'nmap x', { terminal: 't1', target: IN })),
      counted(shell('x2', 'nmap x', { terminal: 't2', target: IN2 }))
    ]

    // Every group spans two terminals: no hint is needed.
    expect(groupsOf([t1, t2], { snapshot: [t1, t2, ...extra], scope: SCOPED })[0].hint).toBeNull()
    expect(reads).toBe(0)

    // The counter does read when a group needs a hint, so the zero above means something.
    expect(groupsOf([t1], { snapshot: [t1, ...extra], scope: SCOPED })[0].hint).toBe(IN)
    expect(reads).toBeGreaterThan(0)
  })
})

// ── Order ──────────────────────────────────────────────────────────────────

describe('the order of the groups', () => {
  const rows = (): DeliverableRow[] => [
    shell('m1', 'make all'),
    shell('l1', 'ls'),
    shell('c1', 'cd /tmp'), shell('c2', 'cd /tmp'),
    shell('v1', 'vim x'), shell('v2', 'vim x'), shell('v3', 'vim x')
  ]

  it('17: larger groups first, and a tie is decided by key', () => {
    expect(keys(groupsOf(rows()))).toEqual(['cmd:vim', 'cmd:cd', 'cmd:ls', 'cmd:make'])
  })

  it('18: the same rows in reverse order give the same groups; only `ids` follows the input', () => {
    const forward = groupsOf(rows())
    const reverse = groupsOf(rows().reverse())
    expect(keys(reverse)).toEqual(keys(forward))
    for (const g of forward) {
      const other = find(reverse, g.key)
      expect([...other.ids].sort()).toEqual([...g.ids].sort())
      expect(other.sessions).toBe(g.sessions)
      expect(other.hint).toBe(g.hint)
    }
    expect(find(forward, 'cmd:vim').ids).toEqual(['v1', 'v2', 'v3'])
    expect(find(reverse, 'cmd:vim').ids).toEqual(['v3', 'v2', 'v1'])
  })

  it('a tie is decided by code units, not by locale: an uppercase key comes first', () => {
    expect(keys(groupsOf([shell('a1', 'apt x'), shell('z1', 'Zed x')]))).toEqual(['cmd:Zed', 'cmd:apt'])
  })

  it('`ids` follows the rows as given, also when two operations of one group interleave', () => {
    const interleaved = [
      shell('a1', 'cd /tmp', { commandId: 'ca' }),
      shell('b1', 'cd /x', { commandId: 'cb' }),
      output('a2', 'ca'),
      output('b2', 'cb')
    ]
    expect(find(groupsOf(interleaved), 'cmd:cd').ids).toEqual(['a1', 'b1', 'a2', 'b2'])
    expect(find(groupsOf([...interleaved].reverse()), 'cmd:cd').ids).toEqual(['b2', 'a2', 'b1', 'a1'])
  })
})

// ── Split by terminal ──────────────────────────────────────────────────────

describe('split by terminal', () => {
  const rows = (): DeliverableRow[] => [
    shell('c1', 'cd /tmp', { terminal: 't1' }),
    shell('c2', 'cd /tmp', { terminal: 't1' }),
    shell('c3', 'cd /tmp', { terminal: 't2' }),
    shell('v1', 'vim x', { terminal: 't1' }), shell('v2', 'vim x', { terminal: 't1' }),
    shell('v3', 'vim x', { terminal: 't1' }), shell('v4', 'vim x', { terminal: 't1' }),
    shell('l1', 'ls', { terminal: 't1' })
  ]

  it('19: a split group is replaced at its position by one group per terminal, larger first', () => {
    const groups = groupsOf(rows(), {}, new Set(['cmd:cd']))
    expect(keys(groups)).toEqual(['cmd:vim', 'cmd:cd@t1', 'cmd:cd@t2', 'cmd:ls'])
    expect(find(groups, 'cmd:cd@t1')).toMatchObject({ ids: ['c1', 'c2'], sessions: 1 })
    expect(find(groups, 'cmd:cd@t2')).toMatchObject({ ids: ['c3'], sessions: 1 })
  })

  it('the groups a split leaves are ordered like any others: larger first, then by key', () => {
    const scattered = [
      shell('a', 'cd /tmp', { terminal: 't9' }),
      shell('b', 'cd /tmp', { terminal: 't5' }),
      shell('c', 'cd /tmp', { terminal: 't1' }),
      shell('d', 'cd /tmp', { terminal: 't5' })
    ]
    expect(keys(groupsOf(scattered, {}, new Set(['cmd:cd'])))).toEqual(['cmd:cd@t5', 'cmd:cd@t1', 'cmd:cd@t9'])
  })

  it('20: an operation with no terminal stays under the original key, after the split ones', () => {
    const loose = shell('c4', 'cd /tmp', { terminal: null })
    const groups = groupsOf([...rows(), loose], {}, new Set(['cmd:cd']))
    // With c4 the `cd` group has four rows, tying `vim`, and `cmd:cd` sorts first.
    expect(keys(groups)).toEqual(['cmd:cd@t1', 'cmd:cd@t2', 'cmd:cd', 'cmd:vim', 'cmd:ls'])
    expect(find(groups, 'cmd:cd')).toEqual({ key: 'cmd:cd', ids: ['c4'], sessions: 0, hint: null })
  })

  it('21: a split never divides an operation', () => {
    const start = shell('s1', 'cd /tmp', { terminal: 't1', commandId: 'cs' })
    const groups = groupsOf([start, output('s2', 'cs'), shell('s3', 'cd /tmp', { terminal: 't2' })], {}, new Set(['cmd:cd']))
    expect(find(groups, 'cmd:cd@t1').ids).toEqual(['s1', 's2'])
    expect(find(groups, 'cmd:cd@t2').ids).toEqual(['s3'])
    expect(keys(groups)).not.toContain('cmd:cd')
  })

  it('22: a key in `split` that names no group changes nothing', () => {
    expect(groupsOf(rows(), {}, new Set(['cmd:nothing', 'host:10.0.0.0/24']))).toEqual(groupsOf(rows()))
  })

  it('a split group carries the hint of its own terminal', () => {
    const snapshot = [
      ...rows(),
      shell('x1', 'nmap x', { terminal: 't1', target: IN, timestamp: T0 + 1 }),
      shell('x2', 'nmap x', { terminal: 't2', target: IN2, timestamp: T0 + 1 })
    ]
    const groups = groupsOf(rows(), { snapshot, scope: SCOPED }, new Set(['cmd:cd']))
    expect(find(groups, 'cmd:cd@t1').hint).toBe(IN)
    expect(find(groups, 'cmd:cd@t2').hint).toBe(IN2)
  })
})

// ── Invariants over one mixed request ──────────────────────────────────────

/** At least thirty rows with every key, both tiers, a mark, a cleared row, and
 *  rows that are not `ask`. */
function mixed(): { rows: DeliverableRow[]; options: ReqOptions } {
  const rows: DeliverableRow[] = []
  // ai: two sessions, a call and its result each
  rows.push(tool('ai1', 'u1', 's1'), tool('ai2', 'u1', 's1', 'tool_result'), tool('ai3', 'u2', 's2'))
  // host: a /24 of addresses and a registrable domain, both tiers
  rows.push(dns('ho1', '10.9.9.9'), dns('ho2', '10.9.9.77', 'logged'), dns('ho3', 'dev.target.com'), dns('ho4', 'www.target.com', 'logged'))
  // cmd: several programs on two terminals, with output rows of their own
  for (let i = 0; i < 6; i++) rows.push(shell(`cd${i}`, 'cd /tmp', { terminal: i % 3 === 0 ? 't2' : 't1', commandId: `ccd${i}` }))
  rows.push(output('cdo0', 'ccd0'), output('cdo1', 'ccd1'))
  rows.push(shell('vim1', 'sudo vim x'), shell('ls1', '/usr/bin/ls -la', { terminal: null }), shell('px1', 'proxychains nmap -sV x', { terminal: 't2' }))
  // kind:command (unreadable line), file:, kind:network
  rows.push(shell('un1', 'echo "unclosed'))
  rows.push(row({ id: 'sc1', agentType: 'screenshot', data: { subtype: 'screenshot' } }))
  rows.push(row({ id: 'sc2', agentType: 'screenshot', tier: 'logged', data: { subtype: 'screenshot' } }))
  rows.push(row({ id: 'nw1', agentType: 'dns', data: { subtype: 'dns_query' } }))
  // not ask: in scope, marked withhold, cleared
  rows.push(shell('in1', 'nmap -sV x', { target: IN }), shell('in2', 'nmap -sV x', { target: IN2, tier: 'logged' }))
  rows.push(shell('mk1', 'cd /tmp', { commandId: 'cmk' }), output('mk2', 'cmk'))
  rows.push(shell('cl1', 'cd /tmp', { commandId: 'ccl' }))
  // filler to take the request past thirty rows with more than one operation each
  for (let i = 0; i < 6; i++) rows.push(shell(`ma${i}`, 'make all', { terminal: i % 2 === 0 ? 't1' : 't2' }))
  return { rows, options: { scope: SCOPED, marks: [withhold(1, 'mk1')], cleared: ['cl1'] } }
}

describe('invariants over one mixed request', () => {
  const { rows, options } = mixed()
  const req = request(rows, options)
  const summary = [...deliver(req)].pop() as DeliverySummary

  it('the fixture has thirty rows, every key and rows that are not `ask`', () => {
    expect(rows.length).toBeGreaterThanOrEqual(30)
    const groups = questionGroups(req)
    const prefixes = new Set(groups.map((g) => g.key.split(':')[0]))
    expect([...prefixes].sort()).toEqual(['ai', 'cmd', 'file', 'host', 'kind'])
    expect(keys(groups)).toEqual(expect.arrayContaining(['kind:command', 'kind:network', 'file:screenshot']))
    expect(summary.delivered).toBeGreaterThan(0)
    expect(summary.withheld.operatorExcluded + summary.withheld.cleared).toBeGreaterThan(0)
    expect(new Set(rows.map((r) => r.tier))).toEqual(new Set(['chained', 'logged']))
  })

  it('23: every `ask` row is in exactly one group, and the total is `deliver`\'s `unanswered`', () => {
    const ids = questionGroups(req).flatMap((g) => g.ids)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBe(summary.withheld.unanswered)
    expect(ids).not.toContain('in1')
    expect(ids).not.toContain('mk1')
    expect(ids).not.toContain('cl1')
  })

  it('every group\'s `ids` is in the order the rows were given, also with a split', () => {
    const at = new Map(rows.map((r, i) => [r.id, i]))
    const plain = questionGroups(req)
    for (const groups of [plain, questionGroups(req, { split: new Set(plain.map((g) => g.key)) })]) {
      for (const g of groups) {
        const places = g.ids.map((id) => at.get(id) as number)
        expect(places).toEqual([...places].sort((a, b) => a - b))
      }
    }
  })

  it('24: all `ask` rows of one operation are in one group, also with a split', () => {
    const plain = questionGroups(req)
    const every = new Set(plain.map((g) => g.key))
    for (const groups of [plain, questionGroups(req, { split: every })]) {
      const groupOf = new Map<string, string>()
      for (const g of groups) for (const id of g.ids) groupOf.set(id, g.key)
      const byOperation = new Map<string, Set<string>>()
      for (const r of rows) {
        const key = groupOf.get(r.id)
        if (key === undefined) continue
        const set = byOperation.get(operationKey(r)) ?? new Set<string>()
        set.add(key)
        byOperation.set(operationKey(r), set)
      }
      expect(byOperation.size).toBeGreaterThan(10)
      for (const set of byOperation.values()) expect(set.size).toBe(1)
    }
  })

  it('25: it changes neither the request nor its rows', () => {
    const before = structuredClone({ rows: req.rows, snapshot: req.snapshot, marks: req.marks, scope: req.scope })
    questionGroups(req, { split: new Set(['cmd:cd', 'host:target.com']) })
    expect({ rows: req.rows, snapshot: req.snapshot, marks: req.marks, scope: req.scope }).toEqual(before)
  })
})
