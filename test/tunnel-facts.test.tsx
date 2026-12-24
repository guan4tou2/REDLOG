// @vitest-environment jsdom
//
// #176: the Inspector's tunnel section states the facts as written and never
// an end that was not recorded. Synthetic rows only.

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { TunnelFacts } from '../src/renderer/src/components/timeline/TunnelFacts'
import type { RedLogEvent } from '../src/core/db/event-types'

const row = (subtype: string, data: Record<string, unknown>): RedLogEvent => ({
  id: 'e1', timestamp: 1_700_000_005_000, engagementId: 'e', sessionId: 's', operatorId: 'op',
  agentType: 'shell', hostname: 'h', sourceIP: null, targetId: null, data: { subtype, shell: 'zsh', ...data }, createdAt: 1_700_000_005_000
} as RedLogEvent)
const t = (key: string): string => key

afterEach(cleanup)

describe('the Inspector tunnel section', () => {
  it('lists each tunnel with what was written, and when the command ran', () => {
    render(<TunnelFacts event={row('command_end', { command: 'ssh -N -L 8080:10.0.0.5:80 -D 1080 jump', duration_sec: 5, exit_code: 0 })} t={t} />)
    const facts = screen.getAllByTestId('detail-tunnel-fact')
    expect(facts).toHaveLength(2)
    expect(facts[0].textContent).toBe([
      'timeline.tunnel.tool', 'ssh timeline.tunnel.kind.local',
      'timeline.tunnel.written', '-L 8080:10.0.0.5:80',
      'timeline.tunnel.listen', '8080',
      'timeline.tunnel.target', '10.0.0.5:80',
      'timeline.tunnel.via', 'jump'
    ].join(''))
    expect(facts[1].textContent).not.toContain('timeline.tunnel.target')
    expect(screen.getByTestId('detail-tunnel-span').textContent).toBe('timeline.tunnel.ran')
  })

  it('says the end is not recorded for a backgrounded tool', () => {
    render(<TunnelFacts event={row('command_end', { command: 'ssh -fNL 8080:10.0.0.5:80 jump', duration_sec: 1, exit_code: 0 })} t={t} />)
    expect(screen.getByTestId('detail-tunnel-span').textContent).toBe('timeline.tunnel.startedAt\ntimeline.tunnel.endBackground')
  })

  it('draws nothing for a command that opens no tunnel, or one it cannot read', () => {
    render(<TunnelFacts event={row('command_end', { command: 'nmap -sV 10.0.0.5' })} t={t} />)
    render(<TunnelFacts event={row('command_end', { command: 'ssh -L $P:10.0.0.5:80 jump' })} t={t} />)
    expect(screen.queryByTestId('detail-tunnel')).toBeNull()
  })
})
