import { describe, expect, it } from 'vitest'
import { readyTerminalTarget } from '../src/renderer/src/lib/terminalRunner'

// "Run in terminal" types a setup command into RedLog's own terminal (#98).
// The first press after launch used to vanish: the tab existed, its shell did
// not yet, and the write went to a pty that was never there.

describe('readyTerminalTarget', () => {
  it('holds the command while the tab has no shell yet', () => {
    expect(readyTerminalTarget([{ id: 't1', pid: 0, alive: true }], 't1')).toBeNull()
  })

  it('hands it over once the shell has a PID', () => {
    expect(readyTerminalTarget([{ id: 't1', pid: 4242, alive: true }], 't1')).toBe('t1')
  })

  it('uses the active tab, else the first', () => {
    const tabs = [{ id: 'a', pid: 1, alive: true }, { id: 'b', pid: 2, alive: true }]
    expect(readyTerminalTarget(tabs, 'b')).toBe('b')
    expect(readyTerminalTarget(tabs, null)).toBe('a')
  })

  it('does not type into a shell that has exited', () => {
    expect(readyTerminalTarget([{ id: 't1', pid: 7, alive: false }], 't1')).toBeNull()
  })

  it('holds it when there is no tab at all', () => {
    expect(readyTerminalTarget([], null)).toBeNull()
  })
})
