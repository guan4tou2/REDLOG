// @vitest-environment jsdom
//
// The Timeline Inspector states a signal-range exit as the bare code and puts
// the shell convention in its `title` (2026-12-02). Nothing rendered this
// component, so the `title` was covered by typecheck only. It is rendered here
// on its own: every value the Inspector shows arrives as a prop, so it needs no
// Timeline around it — only the note field's read, which is stubbed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { TimelineEventInspector } from '../src/renderer/src/components/timeline/TimelineEventInspector'
import { I18nProvider } from '../src/renderer/src/i18n'
import type { RedLogEvent } from '../src/core/db/event-types'

const ev = (data: Record<string, unknown>): RedLogEvent => ({
  id: 'e1', timestamp: 1_700_000_000_000, engagementId: 'e', sessionId: 's', operatorId: 'op',
  agentType: 'shell', hostname: 'h', sourceIP: null, targetId: null, data, createdAt: 1_700_000_000_000
} as RedLogEvent)

function drawInspector(event: RedLogEvent): void {
  render(
    <I18nProvider>
      <TimelineEventInspector
        headerRef={{ current: null }}
        event={event}
        pluginTypes={[]}
        tierChip={false}
        doNotExport={false}
        onToggleDoNotExport={vi.fn()}
        onAround={vi.fn()}
        operatorLabel={(id) => id}
        titleOf={(e) => String(e.data?.command ?? e.id)}
        badges={undefined}
        effects={undefined}
        fold={undefined}
        paired={undefined}
        allLoaded
        focusChainOn
        showJson={false}
        lookup={() => undefined}
        onJump={vi.fn()}
        onSelect={vi.fn()}
        onResolve={vi.fn()}
        scrollToTs={vi.fn()}
        onAmend={vi.fn()}
        t={(key: string, vars?: Record<string, string | number>) => (vars ? `${key} ${JSON.stringify(vars)}` : key)}
      />
    </I18nProvider>
  )
}

beforeEach(() => {
  localStorage.setItem('redlog-locale', 'en')
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { getNote: vi.fn(async () => null), setNote: vi.fn(async () => null) }
  }
})
afterEach(() => { cleanup(); localStorage.clear() })

describe('the Inspector states a signal-range exit', () => {
  it('shows the bare code and titles it with the shell convention for zsh', () => {
    drawInspector(ev({ subtype: 'command_end', command: 'sleep 9', exit_code: 130, shell: 'zsh' }))
    const exit = screen.getByTestId('detail-exit')
    expect(exit.textContent).toBe('130')
    expect(exit.getAttribute('title')).toBe('activity.result.signalNamed {"n":2,"name":"SIGINT"}')
  })

  // The convention is bash's and zsh's. Where the shell is not one RedLog
  // knows, the code stands alone and says nothing about a signal.
  it('shows the code with no title for a shell it cannot confirm', () => {
    drawInspector(ev({ subtype: 'command_end', command: 'sleep 9', exit_code: 130, shell: 'powershell' }))
    const exit = screen.getByTestId('detail-exit')
    expect(exit.textContent).toBe('130')
    expect(exit.getAttribute('title')).toBeNull()
  })

  it('gives an ordinary failure no title', () => {
    drawInspector(ev({ subtype: 'command_end', command: 'false', exit_code: 1, shell: 'zsh' }))
    const exit = screen.getByTestId('detail-exit')
    expect(exit.textContent).toBe('1')
    expect(exit.getAttribute('title')).toBeNull()
  })
})

// #176. The pane a shell row came from, beside its PID, only when the row
// carries one.
describe('the Inspector states the tmux pane', () => {
  it('shows session:window.pane and the pane id', () => {
    drawInspector(ev({ subtype: 'command_end', command: 'id', exit_code: 0, shell: 'zsh', pid: 7, tmux_pane: '%12', tmux_target: 'op:2.1' }))
    expect(screen.getByTestId('detail-tmux').textContent).toBe('op:2.1 %12')
  })

  it('shows nothing for a row from outside tmux, or from before #176', () => {
    drawInspector(ev({ subtype: 'command_end', command: 'id', exit_code: 0, shell: 'zsh', pid: 7 }))
    expect(screen.queryByTestId('detail-tmux')).toBeNull()
  })
})
