import { describe, it, expect } from 'vitest'
import { pivotsMayChange } from '../src/main/pivot-refresh'

const commandEnd = { agentType: 'shell', data: { subtype: 'command_end', command: 'ls' } }

describe('pivotsMayChange', () => {
  it('skips a command_end when no relay node is listed in this project', () => {
    expect(pivotsMayChange(commandEnd, { projectId: 'p1', count: 0 }, 'p1')).toBe(false)
  })

  it('recomputes on a command_end while a node is listed, since it may be the tunnel ending', () => {
    expect(pivotsMayChange(commandEnd, { projectId: 'p1', count: 1 }, 'p1')).toBe(true)
  })

  it('recomputes when there is no answer yet, or the answer belongs to another project', () => {
    expect(pivotsMayChange(commandEnd, null, 'p1')).toBe(true)
    expect(pivotsMayChange(commandEnd, { projectId: 'p0', count: 0 }, 'p1')).toBe(true)
  })

  it('recomputes on a command_start that opens a tunnel, and on no other start', () => {
    const start = (command: string, shell = 'zsh') => ({ agentType: 'shell', data: { subtype: 'command_start', command, shell } })
    expect(pivotsMayChange(start('ssh -fN -L 8080:10.0.0.5:80 user@10.0.0.9'), { projectId: 'p1', count: 0 }, 'p1')).toBe(true)
    expect(pivotsMayChange(start('sshuttle -r user@10.0.0.9 10.0.0.0/24', 'pwsh'), { projectId: 'p1', count: 0 }, 'p1')).toBe(true)
    expect(pivotsMayChange(start('ssh user@10.0.0.9'), null, 'p1')).toBe(false)
    expect(pivotsMayChange(start('ls'), null, 'p1')).toBe(false)
  })

  it('never recomputes on other events, the legacy pivot rows included', () => {
    expect(pivotsMayChange({ agentType: 'pivot', data: { subtype: 'opened' } }, { projectId: 'p1', count: 0 }, 'p1')).toBe(false)
    expect(pivotsMayChange({ agentType: 'scanner', data: { subtype: 'command_end' } }, null, 'p1')).toBe(false)
  })
})
