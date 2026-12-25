// @vitest-environment jsdom
//
// Owner ruling on #319 (2026-12-25): periodic screenshots keep RedLog's own
// window visible, so a frame can show the Timeline, withheld rows included.
// When the operator picks an automatic screenshot (periodic, or before
// 2026-11-18 on command end or idle) for export, its preview carries the
// warning 「此圖可能包含 RedLog 視窗內容」. A screenshot someone took, or an
// automatic one still excluded, shows no warning.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { TimelineEventInspector } from '../src/renderer/src/components/timeline/TimelineEventInspector'
import { I18nProvider } from '../src/renderer/src/i18n'
import type { RedLogEvent } from '../src/core/db/event-types'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'

const shot = (trigger: string): RedLogEvent => ({
  id: 'e1', timestamp: 1_700_000_000_000, engagementId: 'e', sessionId: 's', operatorId: 'op',
  agentType: 'screenshot', hostname: 'h', sourceIP: null, targetId: null,
  data: { trigger, filename: `x_${trigger}.jpg`, filePath: `/p/screenshots/x_${trigger}.jpg`, width: 10, height: 10, sha256: 'a'.repeat(64) },
  createdAt: 1_700_000_000_000
} as RedLogEvent)

function draw(event: RedLogEvent, props: { doNotExport: boolean; exportAutomatic: boolean }): void {
  render(
    <I18nProvider>
      <TimelineEventInspector
        headerRef={{ current: null }} event={event} pluginTypes={[]} tierChip={false}
        doNotExport={props.doNotExport} exportAutomatic={props.exportAutomatic}
        onToggleDoNotExport={vi.fn()} onAround={vi.fn()} operatorLabel={(id) => id}
        titleOf={(e) => e.id} badges={undefined} effects={undefined} fold={undefined} paired={undefined}
        allLoaded focusChainOn showJson={false} lookup={() => undefined} onJump={vi.fn()} onSelect={vi.fn()}
        onResolve={vi.fn()} scrollToTs={vi.fn()} onAmend={vi.fn()}
        t={(key: string) => key}
      />
    </I18nProvider>
  )
}

beforeEach(() => {
  localStorage.setItem('redlog-locale', 'en')
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { getNote: vi.fn(async () => null), setNote: vi.fn(async () => null) },
    screenshots: { read: vi.fn(async () => null), dataUrl: vi.fn(async () => null) }
  }
})
afterEach(() => { cleanup(); localStorage.clear() })

describe('the window warning on a picked automatic screenshot', () => {
  it.each(['periodic', 'command', 'idle'])('shows on a picked %s screenshot', (trigger) => {
    draw(shot(trigger), { doNotExport: false, exportAutomatic: true })
    expect(screen.getByTestId('automatic-shot-window-warning').textContent).toBe('timeline.automaticShotWindowWarning')
  })

  it('does not show while the automatic screenshot is still excluded', () => {
    draw(shot('periodic'), { doNotExport: true, exportAutomatic: true })
    expect(screen.queryByTestId('automatic-shot-window-warning')).toBeNull()
  })

  it('does not show on a screenshot someone took', () => {
    draw(shot('manual'), { doNotExport: false, exportAutomatic: false })
    expect(screen.queryByTestId('automatic-shot-window-warning')).toBeNull()
  })

  it('says it in both languages, in the owner\'s words in zh-TW', () => {
    expect((zh as Record<string, string>)['timeline.automaticShotWindowWarning']).toBe('此圖可能包含 RedLog 視窗內容')
    expect((en as Record<string, string>)['timeline.automaticShotWindowWarning']).toBe('This image may contain RedLog window content')
  })
})
