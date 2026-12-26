// @vitest-environment jsdom
//
// UI v2 P1-4, PR A. The Timeline's toolbar is drawn in every data state
// (§14), so the page keeps its controls and does not jump; a failed later read
// says when the rows on screen were last read; and an archived project offers
// every Timeline write in place, disabled, with the reason (§10.2).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import TimelinePanel from '../src/renderer/src/components/Timeline'
import { FilterProvider } from '../src/renderer/src/lib/FilterContext'
import { I18nProvider } from '../src/renderer/src/i18n'
import { TimelineQueryStrip } from '../src/renderer/src/components/timeline/TimelineQueryStrip'
import { EventNoteField } from '../src/renderer/src/components/timeline/EventNoteField'
import { MarkerDetail } from '../src/renderer/src/components/MarkerDetail'
import { useTrackGestures } from '../src/renderer/src/hooks/useTrackGestures'
import { _resetShellState, setProjectReadOnly } from '../src/renderer/src/lib/shellStore'
import { installTimelineBridge, makeEvent, page, type TimelineBridge } from './helpers/timeline-bridge'
import en from '../src/renderer/src/i18n/en.json'
import type { RedLogEvent } from '../src/core/db/events'

const T0 = 1_700_000_000_000
const t = (key: string, vars?: Record<string, string | number>): string =>
  Object.entries(vars ?? {}).reduce((s, [k, v]) => s.replace(`{{${k}}}`, String(v)), (en as Record<string, string>)[key] ?? key)

let bridge: TimelineBridge
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('redlog-locale', 'en')
  _resetShellState()
  bridge = installTimelineBridge()
})
afterEach(() => { cleanup(); _resetShellState() })

const timeline = (): void => { render(<I18nProvider><FilterProvider><TimelinePanel /></FilterProvider></I18nProvider>) }

describe('the Timeline toolbar in every data state (§14)', () => {
  it('is drawn while the first page loads', async () => {
    bridge.queryPage.mockImplementation(() => new Promise(() => {}))
    timeline()
    expect(await screen.findByTestId('timeline-state-loading')).toBeTruthy()
    expect(screen.getByTestId('timeline-toolbar')).toBeTruthy()
  })

  it('is drawn when the first read fails, beside the reason and Retry', async () => {
    bridge.queryPage.mockRejectedValue(new Error('database is locked'))
    timeline()
    expect(await screen.findByTestId('timeline-state-failed')).toBeTruthy()
    expect(screen.getByTestId('timeline-toolbar')).toBeTruthy()
  })

  it('is drawn over a project with no events', async () => {
    bridge.queryPage.mockResolvedValue(page([]))
    timeline()
    expect(await screen.findByTestId('timeline-state-empty')).toBeTruthy()
    expect(screen.getByTestId('timeline-toolbar')).toBeTruthy()
  })

  it('stays mounted as the rows arrive: a "More" panel opened while loading is still open', async () => {
    let land: (p: ReturnType<typeof page>) => void = () => {}
    bridge.queryPage.mockImplementation(() => new Promise((resolve) => { land = resolve }))
    timeline()
    await screen.findByTestId('timeline-state-loading')
    expect(screen.getByTestId('timeline-toolbar')).toBeTruthy()
    fireEvent.click(screen.getByTestId('timeline-more-menu'))
    expect(screen.getByTestId('timeline-more-panel')).toBeTruthy()
    await act(async () => { land(page([makeEvent('e1', T0 - 1000), makeEvent('e2', T0)])) })
    await waitFor(() => expect(screen.queryByTestId('timeline-state-loading')).toBeNull())
    expect(screen.getByTestId('timeline-more-panel')).toBeTruthy()
  })
})

describe('the last known read (§14)', () => {
  const strip = (over: Partial<Parameters<typeof TimelineQueryStrip>[0]>): void => {
    render(<I18nProvider><TimelineQueryStrip parseOutcome={null} queried={false} boxState="idle" matchCount={0} hiddenByCollapse={0}
      earlier={{ state: 'none' }} loadBack={null} pageFailed={false} liveFailed={false} outsideFilter={false}
      onRetryQuery={() => {}} onLoadEarlier={() => {}} onRetryEarlier={() => {}} onDismissLoadBack={() => {}}
      onRetryLoadBack={() => {}} onRetryPage={() => {}} onRetryLive={() => {}} onDismissOutside={() => {}} t={t} {...over} /></I18nProvider>)
  }

  it('says when the rows on screen were last read, beside a failed page', () => {
    strip({ pageFailed: true, lastReadAt: new Date(2026, 11, 26, 14, 3, 9).getTime() })
    expect(screen.getByTestId('timeline-page-failed')).toBeTruthy()
    expect(screen.getByTestId('timeline-last-read').textContent).toContain('14:03:09')
  })

  it('and beside a failed live read', () => {
    strip({ liveFailed: true, lastReadAt: T0 })
    expect(screen.getByTestId('timeline-last-read')).toBeTruthy()
  })

  it('says nothing about it while every read succeeds, or before any did', () => {
    strip({ outsideFilter: true, lastReadAt: T0 })
    expect(screen.queryByTestId('timeline-last-read')).toBeNull()
    cleanup()
    strip({ pageFailed: true, lastReadAt: null })
    expect(screen.queryByTestId('timeline-last-read')).toBeNull()
  })
})

describe('an archived project in the Timeline (§10.2)', () => {
  beforeEach(() => { setProjectReadOnly(true) })

  it('offers "drop a marker here" disabled, says why, and drops nothing', async () => {
    const contextMenu = vi.fn(async () => 'drop-marker')
    ;(window.redlog as unknown as { ui: unknown }).ui = { contextMenu }
    const onDropMarker = vi.fn()
    const { result } = renderHook(() => {
      const scroll = useRef<HTMLDivElement | null>(document.createElement('div'))
      return useTrackGestures(scroll, {
        timeSpan: 60_000, fromX: () => T0, trackW: 1000, maxZoomRef: { current: 10 }, minZoom: 1,
        pendingZoomAnchor: { current: null }, setZoom: () => {}, onDropMarker, readOnly: true, t
      })
    })
    const target = document.createElement('div')
    await act(async () => {
      result.current.onContextMenu({ target, clientX: 10, preventDefault: () => {} } as unknown as Parameters<typeof result.current.onContextMenu>[0])
    })
    const items = contextMenu.mock.calls[0][0] as Array<{ id?: string; label?: string; enabled?: boolean }>
    expect(items[0]).toMatchObject({ id: 'drop-marker', enabled: false })
    expect(items[1]).toMatchObject({ label: en['shell.readOnlyBlocked'], enabled: false })
    expect(onDropMarker).not.toHaveBeenCalled()
  })

  it('shows the event note read-only, says why, and writes nothing on blur', async () => {
    const setNote = vi.fn(async () => null)
    ;(window.redlog.events as unknown as { setNote: unknown }).setNote = setNote
    render(<I18nProvider><EventNoteField eventId="e1" t={t} /></I18nProvider>)
    const field = await screen.findByTestId('event-note') as HTMLTextAreaElement
    expect(field.readOnly).toBe(true)
    expect(field.title).toBe(en['shell.readOnlyBlocked'])
    fireEvent.focus(field)
    fireEvent.blur(field)
    expect(setNote).not.toHaveBeenCalled()
  })

  it('offers the marker amendment disabled, with the reason', () => {
    const marker = {
      id: 'm1', timestamp: T0, engagementId: 'eng', sessionId: 's', operatorId: 'op', agentType: 'marker', hostname: 'h',
      sourceIP: null, targetId: null, data: { title: 'found it', severity: 'info', notes: '', category: 'custom' },
      createdAt: T0, monotonicNs: '0', hash: 'a'.repeat(64)
    } as RedLogEvent
    render(<I18nProvider><MarkerDetail event={marker} fold={undefined} linkedScreenshots={[]} operatorLabel={(id) => id}
      onAmend={() => {}} onSelect={() => {}} onResolveOriginal={() => {}} /></I18nProvider>)
    const amend = screen.getByTestId('marker-amend') as HTMLButtonElement
    expect(amend.disabled).toBe(true)
    expect(amend.title).toBe(en['shell.readOnlyBlocked'])
  })

  it('offers "do not export" disabled in the event inspector, with the reason', async () => {
    bridge.queryPage.mockResolvedValue(page([makeEvent('e1', T0 - 1000), makeEvent('e2', T0)]))
    timeline()
    await waitFor(() => expect(document.querySelectorAll('[data-timeline-event]')).toHaveLength(2))
    const dot = document.querySelectorAll<HTMLElement>('[data-timeline-event]')[0]
    fireEvent.click(dot, { detail: 1 })
    fireEvent.doubleClick(dot)
    const dne = await screen.findByTestId('detail-do-not-export') as HTMLButtonElement
    expect(dne.disabled).toBe(true)
    expect(dne.title).toBe(en['shell.readOnlyBlocked'])
  })
})
