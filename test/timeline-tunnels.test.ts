import { describe, expect, it } from 'vitest'
import type { RedLogEvent } from '../src/core/db/event-types'
import { buildCommandIntervals } from '../src/renderer/src/lib/timelineIntervals'
import { buildTunnelIntervals, tunnelDepths, tunnelOfRow } from '../src/renderer/src/lib/timelineTunnels'
import { tunnelSpanText, tunnelTitleLines } from '../src/renderer/src/lib/tunnelText'

// #176. Synthetic shell rows only: the tunnel interval is the command's own
// start and end, and a tool sent to the background has no recorded end.

const T0 = 1_700_000_000_000
type Extra = Record<string, unknown>
function sh(id: string, ts: number, subtype: string, data: Extra = {}): RedLogEvent {
  return {
    id, timestamp: ts, agentType: 'shell', engagementId: 'eng', sessionId: 's', createdAt: ts, operatorId: 'op', hostname: 'h',
    data: { subtype, shell: 'zsh', pid: 4821, terminalId: 't1', ...data }
  } as unknown as RedLogEvent
}
const start = (id: string, ts: number, cid: string, command: string, data: Extra = {}): RedLogEvent =>
  sh(id, ts, 'command_start', { command_id: cid, command, ...data })
const end = (id: string, ts: number, cid: string, command: string, data: Extra = {}): RedLogEvent =>
  sh(id, ts, 'command_end', { command_id: cid, command, exit_code: 0, duration_sec: 1, ...data })
const tunnels = (rows: RedLogEvent[]) => buildTunnelIntervals(buildCommandIntervals(rows), new Map(rows.map((r) => [r.id, r])))

const FG = 'ssh -N -L 8080:10.0.0.5:80 jump'
const BG = 'ssh -fNL 8080:10.0.0.5:80 jump'

describe('tunnel intervals from command intervals', () => {
  it('a foreground tunnel ends when its command returned', () => {
    const [tn, ...rest] = tunnels([start('s1', T0, 'c1', FG), end('e1', T0 + 600_000, 'c1', FG, { exit_code: 255, duration_sec: 600 })])
    expect(rest).toEqual([])
    expect(tn).toMatchObject({ trackKey: 'terminal:t1', anchorId: 'e1', startTs: T0, endTs: T0 + 600_000, end: 'returned', exitCode: 255 })
    expect(tn.facts[0]).toMatchObject({ tool: 'ssh', kind: 'local', listen: '8080', target: '10.0.0.5:80', via: 'jump' })
  })

  it('a backgrounded tunnel has no recorded end, though its command returned', () => {
    const [tn] = tunnels([start('s1', T0, 'c1', BG), end('e1', T0 + 900, 'c1', BG)])
    expect(tn).toMatchObject({ startTs: T0, endTs: null, end: 'background' })
    const [amp] = tunnels([start('s2', T0, 'c2', 'chisel client 192.0.2.10:8000 R:socks &'), end('e2', T0 + 10, 'c2', 'chisel client 192.0.2.10:8000 R:socks &')])
    expect(amp).toMatchObject({ end: 'background' })
  })

  it('a command with no end loaded has no end', () => {
    const [tn] = tunnels([start('s1', T0, 'c1', FG)])
    expect(tn).toMatchObject({ startTs: T0, endTs: null, end: 'none' })
  })

  it('a command whose start is not loaded starts at its end less its duration', () => {
    const [tn] = tunnels([end('e1', T0 + 60_000, 'c1', FG, { duration_sec: 60 })])
    expect(tn).toMatchObject({ startTs: T0, endTs: T0 + 60_000, end: 'returned' })
  })

  it('reads the command in the syntax of the shell the row recorded', () => {
    const ps = 'ssh -N -L 8080:10.0.0.5:80 $jump'
    expect(tunnels([start('s1', T0, 'c1', ps, { shell: 'powershell' }), end('e1', T0 + 1, 'c1', ps, { shell: 'powershell' })])).toEqual([])
    const call = "& 'C:\\Tools\\ssh.exe' -N -L 8080:10.0.0.5:80 jump"
    expect(tunnels([start('s1', T0, 'c1', call, { shell: 'powershell' }), end('e1', T0 + 1, 'c1', call, { shell: 'powershell' })])).toHaveLength(1)
    expect(tunnels([start('s1', T0, 'c1', call), end('e1', T0 + 1, 'c1', call)])).toEqual([])
  })

  it('skips every command that opens no tunnel', () => {
    expect(tunnels([start('s1', T0, 'c1', 'nmap -sV 10.0.0.5'), end('e1', T0 + 1, 'c1', 'nmap -sV 10.0.0.5')])).toEqual([])
  })
})

describe('one row, for the Inspector', () => {
  it('an end row knows its start from its duration and its end from its time', () => {
    expect(tunnelOfRow(end('e1', T0 + 5_000, 'c1', FG, { duration_sec: 5 }))).toMatchObject({ startTs: T0, endTs: T0 + 5_000, end: 'returned', exitCode: 0 })
    expect(tunnelOfRow(end('e1', T0 + 5_000, 'c1', BG))).toMatchObject({ endTs: null, end: 'background' })
  })

  it('a start row knows only its start', () => {
    expect(tunnelOfRow(start('s1', T0, 'c1', FG))).toMatchObject({ startTs: T0, endTs: null, end: 'none', exitCode: null })
  })

  it('a row that is not a command, or opens no tunnel, has none', () => {
    expect(tunnelOfRow(sh('x', T0, 'session_start', { command: FG }))).toBeNull()
    expect(tunnelOfRow(start('s1', T0, 'c1', 'id'))).toBeNull()
  })
})

describe('the words', () => {
  const t = (key: string, vars?: Record<string, string | number>): string => (vars ? `${key}${JSON.stringify(vars)}` : key)
  it('never states an end that was not recorded', () => {
    expect(tunnelSpanText({ startTs: T0, endTs: null, end: 'background' }, t)).toMatch(/timeline\.tunnel\.endBackground$/)
    expect(tunnelSpanText({ startTs: T0, endTs: null, end: 'none' }, t)).toMatch(/timeline\.tunnel\.endNotRecorded$/)
    expect(tunnelSpanText({ startTs: T0, endTs: T0 + 1000, end: 'returned' }, t)).toMatch(/^timeline\.tunnel\.ran/)
    expect(tunnelSpanText({ startTs: null, endTs: T0, end: 'returned' }, t)).toMatch(/^timeline\.tunnel\.returnedAt/)
  })

  it('titles a tunnel with each fact as written and its end', () => {
    const [tn] = tunnels([start('s1', T0, 'c1', BG), end('e1', T0 + 900, 'c1', BG)])
    expect(tunnelTitleLines(tn, t)).toEqual([
      'timeline.tunnel.titleLine{"name":"ssh timeline.tunnel.kind.local","spec":"-L 8080:10.0.0.5:80"}',
      'timeline.tunnel.endBackground'
    ])
  })
})

describe('overlapping tunnels on one row', () => {
  it('take two heights, per row, and a third shares the second', () => {
    expect(tunnelDepths([
      { trackKey: 'a', x0: 0, x1: 100 },
      { trackKey: 'a', x0: 10, x1: 50 },
      { trackKey: 'a', x0: 20, x1: 30 },
      { trackKey: 'b', x0: 10, x1: 20 },
      { trackKey: 'a', x0: 120, x1: 130 }
    ])).toEqual([0, 1, 1, 0, 0])
  })
})
