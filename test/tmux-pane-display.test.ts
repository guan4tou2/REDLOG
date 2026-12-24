import { describe, it, expect } from 'vitest'
import { tmuxPaneOf, tmuxName, tmuxDetail } from '../src/renderer/src/lib/tmuxPane'
import { eventTitle } from '../src/renderer/src/lib/eventTitle'
import { buildCommandIntervals } from '../src/renderer/src/lib/timelineIntervals'
import type { RedLogEvent } from '../src/core/db/event-types'
import { makeEvent } from './helpers/timeline-bridge'

// #176: what the shell hooks send about the tmux pane, read back for display.
// The fields are the sender's; only the shape the hooks write is taken, so a
// row without them, or with something else in them, names its terminal as
// every row did before.

const ev = (id: string, ts: number, data: Record<string, unknown>): RedLogEvent => makeEvent(id, ts, 'shell', { data })

describe('tmuxPaneOf', () => {
  it.each([
    [{ tmux_pane: '%3', tmux_target: 'op:2.1' }, { pane: '%3', target: 'op:2.1' }],
    [{ tmux_pane: '%0' }, { pane: '%0', target: null }],
    [{ tmux_pane: '%41', tmux_target: '作戰 session:10.3' }, { pane: '%41', target: '作戰 session:10.3' }],
    // A target that is not session:window.pane is dropped; the pane stays.
    [{ tmux_pane: '%3', tmux_target: 'op' }, { pane: '%3', target: null }],
    [{ tmux_pane: '%3', tmux_target: 'op:2' }, { pane: '%3', target: null }],
    [{ tmux_pane: '%3', tmux_target: 'a\nb:1.0' }, { pane: '%3', target: null }],
    [{ tmux_pane: '%3', tmux_target: `${'x'.repeat(201)}:1.0` }, { pane: '%3', target: null }],
    [{ tmux_pane: '%3', tmux_target: 12 }, { pane: '%3', target: null }]
  ])('%j', (data, want) => {
    expect(tmuxPaneOf(data)).toEqual(want)
  })

  it.each([
    [{}], [{ tmux_target: 'op:2.1' }], [{ tmux_pane: '3' }], [{ tmux_pane: '%' }], [{ tmux_pane: '%3a' }],
    [{ tmux_pane: ' %3' }], [{ tmux_pane: 3 }], [{ tmux_pane: '%1234567890' }]
  ])('no pane: %j', (data) => {
    expect(tmuxPaneOf(data)).toBeNull()
  })

  it('names and details', () => {
    expect(tmuxName({ pane: '%3', target: 'op:2.1' })).toBe('tmux op:2.1')
    expect(tmuxName({ pane: '%3', target: null })).toBe('tmux %3')
    expect(tmuxDetail({ pane: '%3', target: 'op:2.1' })).toBe('op:2.1 %3')
    expect(tmuxDetail({ pane: '%3', target: null })).toBe('%3')
  })
})

describe('where a terminal is named', () => {
  it('`redlog stop` in tmux names the pane; outside tmux the title is what it was', () => {
    const base = { subtype: 'capture_stopped', command: 'redlog stop', shell: 'zsh', pid: 4242, terminalId: 'abc-123' }
    expect(eventTitle(ev('a', 1, { ...base, tmux_pane: '%3', tmux_target: 'op:2.1' }))).toContain('tmux op:2.1')
    expect(eventTitle(ev('b', 1, base))).toContain('abc-123')
    expect(eventTitle(ev('c', 1, base))).not.toContain('tmux')
    const { terminalId: _omit, ...noId } = base
    expect(eventTitle(ev('d', 1, noId))).toContain('zsh 4242')
  })

  it('a terminal track carries its pane, and a track from old rows carries none', () => {
    const rows = [
      ev('s1', 1000, { subtype: 'command_start', terminalId: 'ta', command_id: 'c1', command: 'id', shell: 'zsh', pid: 1, tmux_pane: '%5', tmux_target: 'op:0.1' }),
      ev('e1', 2000, { subtype: 'command_end', terminalId: 'ta', command_id: 'c1', command: 'id', shell: 'zsh', pid: 1, exit_code: 0, tmux_pane: '%5', tmux_target: 'op:0.1' }),
      ev('s2', 1000, { subtype: 'command_start', terminalId: 'tb', command_id: 'c2', command: 'id', shell: 'zsh', pid: 2 }),
      ev('e2', 2000, { subtype: 'command_end', terminalId: 'tb', command_id: 'c2', command: 'id', shell: 'zsh', pid: 2, exit_code: 0 })
    ]
    const { tracks } = buildCommandIntervals(rows)
    expect(tracks.find((t) => t.terminalId === 'ta')?.tmux).toEqual({ pane: '%5', target: 'op:0.1' })
    expect(tracks.find((t) => t.terminalId === 'tb')?.tmux).toBeNull()
  })
})
