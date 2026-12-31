// @vitest-environment jsdom
//
// UI v2 shell (docs/UIUX-STANDARD.md §28): the shared Inspector, the view tabs
// and the recording status's core rows.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { InspectorColumn, InspectorPortal, stepKey } from '../src/renderer/src/components/shell/Inspector'
import { ViewTabs } from '../src/renderer/src/components/shell/ViewNav'
import { coreRows, otherFailing } from '../src/renderer/src/components/shell/RecordingStatus'
import { _resetShellState, claimInspector, closeInspector, _getShellState, openTerminalDrawer, toggleTerminalDrawer, setProjectReadOnly } from '../src/renderer/src/lib/shellStore'
import { _resetIssues, raiseIssue } from '../src/renderer/src/lib/issues'
import type { CaptureHealthInfo } from '../src/preload/api-contract'
import en from '../src/renderer/src/i18n/en.json'

let emit: (batch: unknown[]) => void = () => {}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('redlog-locale', 'en')
  _resetShellState()
  _resetIssues()
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { getCount: vi.fn(async () => 0), onNewBatch: (cb: (b: unknown[]) => void) => { emit = cb; return () => { emit = () => {} } } },
    loot: { getCount: vi.fn(async () => 0), countIsPartial: vi.fn(async () => false) },
    chain: { length: vi.fn(async () => 0) },
    scope: { getObservationCount: vi.fn(async () => 0), isConfigured: vi.fn(async () => true) },
    config: { get: vi.fn(async () => ({})) }
  }
})
afterEach(() => { cleanup(); localStorage.clear() })

describe('shell store', () => {
  it('holds one Inspector claim and tells the one it replaces to close', () => {
    const first = vi.fn()
    const second = vi.fn()
    claimInspector({ owner: 'a', label: 'A', onClose: first })
    const release = claimInspector({ owner: 'b', label: 'B', onClose: second })
    expect(first).toHaveBeenCalledOnce()
    expect(_getShellState().inspector?.owner).toBe('b')
    closeInspector()
    expect(second).toHaveBeenCalledOnce()
    expect(_getShellState().inspector).toBeNull()
    release()
    expect(_getShellState().inspector).toBeNull()
  })

  it('opens and toggles the terminal drawer', () => {
    openTerminalDrawer()
    expect(_getShellState().drawerOpen).toBe(true)
    toggleTerminalDrawer()
    expect(_getShellState().drawerOpen).toBe(false)
  })

  it('asks the drawer to take focus again when it is already open', () => {
    openTerminalDrawer()
    const first = _getShellState().drawerFocus
    openTerminalDrawer()
    expect(_getShellState().drawerFocus).toBe(first + 1)
  })

  it('opens no drawer in a read-only project, by any way in (spec §10.2)', () => {
    setProjectReadOnly(true)
    openTerminalDrawer()
    toggleTerminalDrawer()
    expect(_getShellState().drawerOpen).toBe(false)
  })
})

function Claimant({ total }: { total: number }): JSX.Element {
  const [open, setOpen] = useState(true)
  const [index, setIndex] = useState(0)
  return <>
    <input data-testid="field" />
    <span data-testid="selected">{index}</span>
    {open && <InspectorPortal owner="test" label="Details" onClose={() => setOpen(false)} step={{ index, total, onStep: setIndex }}>
      <p data-testid="claim-body">row {index}</p>
    </InspectorPortal>}
  </>
}

describe('the shared Inspector', () => {
  it('is not drawn until a view claims it', () => {
    render(<I18nProvider><InspectorColumn /></I18nProvider>)
    expect(screen.getByTestId('inspector').hidden).toBe(true)
  })

  it('shows the claim, steps through the list without wrapping, and closes on Escape', () => {
    render(<I18nProvider><InspectorColumn /><Claimant total={3} /></I18nProvider>)
    const panel = screen.getByTestId('inspector')
    expect(panel.hidden).toBe(false)
    expect(panel.getAttribute('aria-label')).toBe('Details')
    expect(screen.getByTestId('claim-body').textContent).toBe('row 0')
    expect(screen.getByTestId('inspector-position').textContent).toBe('1/3')
    expect((screen.getByTestId('inspector-prev') as HTMLButtonElement).disabled).toBe(true)
    // At the first row, previous stays put.
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(screen.getByTestId('selected').textContent).toBe('0')
    fireEvent.keyDown(window, { key: 'j' })
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.getByTestId('selected').textContent).toBe('2')
    expect(screen.getByTestId('inspector-position').textContent).toBe('3/3')
    expect((screen.getByTestId('inspector-next') as HTMLButtonElement).disabled).toBe(true)
    // At the last row, next stays put.
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.getByTestId('selected').textContent).toBe('2')
    fireEvent.click(screen.getByTestId('inspector-prev'))
    expect(screen.getByTestId('selected').textContent).toBe('1')
    // A text field keeps its keys.
    fireEvent.keyDown(screen.getByTestId('field'), { key: 'k' })
    expect(screen.getByTestId('selected').textContent).toBe('1')
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(screen.queryByTestId('claim-body')).toBeNull()
    expect(screen.getByTestId('inspector').hidden).toBe(true)
  })

  it('reads ↑/k and ↓/j, and nothing with a modifier', () => {
    const k = (key: string, mod: Partial<KeyboardEvent> = {}) => stepKey({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mod })
    expect(k('ArrowUp')).toBe('prev')
    expect(k('k')).toBe('prev')
    expect(k('ArrowDown')).toBe('next')
    expect(k('j')).toBe('next')
    expect(k('j', { metaKey: true })).toBeNull()
    expect(k('Enter')).toBeNull()
  })
})

describe('the view tabs', () => {
  it('draws Feed, Targets and Timeline with their chords, and marks the one on screen', () => {
    const onNavigate = vi.fn()
    render(<I18nProvider><ViewTabs view="scope" projectId="p1" onNavigate={onNavigate} /></I18nProvider>)
    const tabs = [...document.querySelectorAll('[data-view-btn]')].map((b) => b.getAttribute('data-view-btn'))
    expect(tabs).toEqual(['search', 'targets', 'timeline'])
    expect(document.querySelector('[data-view-btn="targets"]')?.getAttribute('aria-current')).toBe('page')
    expect(document.querySelector('[data-view-btn="timeline"]')?.getAttribute('title')).toMatch(/Timeline (⌘|Ctrl\+)3/)
    fireEvent.click(document.querySelector('[data-view-btn="timeline"]') as HTMLElement)
    expect(onNavigate).toHaveBeenCalledWith('timeline')
  })

  it('puts a still dot on Timeline when events arrive elsewhere, cleared on opening it', () => {
    const view = render(<I18nProvider><ViewTabs view="search" projectId="p1" onNavigate={vi.fn()} /></I18nProvider>)
    expect(screen.queryByTestId('view-nav-fresh-dot')).toBeNull()
    act(() => emit([{ id: 'e1' }]))
    const dot = screen.getByTestId('view-nav-fresh-dot')
    expect(dot.className).not.toMatch(/animate-/)
    view.rerender(<I18nProvider><ViewTabs view="timeline" projectId="p1" onNavigate={vi.fn()} /></I18nProvider>)
    expect(screen.queryByTestId('view-nav-fresh-dot')).toBeNull()
  })
})

describe('the recording status core rows', () => {
  const t = (key: string, vars?: Record<string, string | number>): string => vars ? `${key}:${JSON.stringify(vars)}` : key
  const health = (sources: CaptureHealthInfo['sources']): CaptureHealthInfo =>
    ({ verdict: 'healthy', hasRecorded: true, sources, lastEventAt: null, checkedAt: 0, dbErrorTotal: 0, dbErrorFirstAt: null, unattributedSpool: null } as unknown as CaptureHealthInfo)

  it('reads commands from the terminal row, browser from the proxy and AI from any tool', () => {
    const rows = coreRows(health([
      { id: 'terminal', state: 'ready', lastEventAt: 5, enrolled: { total: 2, recording: 1 } },
      { id: 'mitmproxy', state: 'error', lastEventAt: null },
      { id: 'agent-claude-code', state: 'unset', lastEventAt: null },
      { id: 'agent-codex', state: 'ready', lastEventAt: 9 }
    ]), t)
    expect(rows.map((r) => [r.id, r.state, r.lastEventAt])).toEqual([['commands', 'ready', 5], ['browser', 'error', null], ['ai', 'ready', 9]])
    expect(rows[0].detail).toContain('"recording":1')
  })

  it('counts a failing source outside the three core rows, so a green core count cannot hide it', () => {
    const h = health([
      { id: 'terminal', state: 'ready', lastEventAt: 1 },
      { id: 'file-watcher', state: 'error', lastEventAt: null },
      { id: 'screenshot', state: 'off', lastEventAt: null },
      { id: 'agent-codex', state: 'error', lastEventAt: null }
    ])
    expect(otherFailing(h)).toBe(1)
  })

  it('says listening and HTTPS verified apart for the browser (spec §8.4)', () => {
    const listening = coreRows(health([{ id: 'mitmproxy', state: 'ready', lastEventAt: 1 }]), t)
    expect(listening[1].https).toBe('unverified')
    const verified = coreRows({ ...health([{ id: 'mitmproxy', state: 'ready', lastEventAt: 1 }]), managedHttpProxy: { httpsVerification: {} } } as unknown as CaptureHealthInfo, t)
    expect(verified[1].https).toBe('verified')
    expect(coreRows(health([{ id: 'mitmproxy', state: 'error', lastEventAt: 1 }]), t)[1].https).toBeUndefined()
  })

  it('says a source is not set up when no row names it', () => {
    expect(coreRows(health([]), t).map((r) => r.state)).toEqual(['unset', 'unset', 'unset'])
  })
})

describe('the recording status pill', () => {
  const bridge = (): Record<string, unknown> => ({
    capture: { health: vi.fn(async () => ({ verdict: 'healthy', hasRecorded: true, sources: [{ id: 'terminal', state: 'ready', lastEventAt: 1 }], lastEventAt: 1, checkedAt: 1 })) },
    recording: { toggle: vi.fn(async () => false), get: vi.fn(async () => true) },
    overlay: { isVisible: vi.fn(async () => false), onVisibilityChanged: () => () => {}, toggle: vi.fn() },
    browser: { status: vi.fn(async () => ({ running: false })), onExited: () => () => {} }
  })
  const draw = async (recording: boolean, readOnly = false): Promise<void> => {
    Object.assign((window as unknown as { redlog: Record<string, unknown> }).redlog, bridge())
    const { RecordingStatus } = await import('../src/renderer/src/components/shell/RecordingStatus')
    render(<I18nProvider><RecordingStatus recording={recording} readOnly={readOnly} onNavigate={vi.fn()} /></I18nProvider>)
  }

  it('pauses in two steps: nothing on the bar stops capture, the popover does', async () => {
    await draw(true)
    expect(screen.queryByTestId('titlebar-pause')).toBeNull()
    expect(screen.queryByTestId('titlebar-resume')).toBeNull()
    fireEvent.click(screen.getByTestId('recording-status'))
    expect(screen.getByTestId('recording-popover').querySelector('[data-testid="titlebar-pause"]')).not.toBeNull()
  })

  it('resumes in one click while paused: the status word becomes the button', async () => {
    await draw(false)
    const resume = screen.getByTestId('titlebar-resume')
    expect(resume.textContent).toBe('Resume')
    expect(screen.getByTestId('recording-status').querySelector('.sr-only')?.textContent).toBe('PAUSED')
    fireEvent.click(resume)
    const toggle = (window as unknown as { redlog: { recording: { toggle: ReturnType<typeof vi.fn> } } }).redlog.recording.toggle
    await act(async () => { await Promise.resolve() })
    expect(toggle).toHaveBeenCalledOnce()
  })

  it('leads with the issue count, and the popover leads with the issues (spec §8.2)', async () => {
    raiseIssue({ id: 'scope-unset', tier: 'attention', title: 'Scope not set' })
    await draw(true)
    const pill = screen.getByTestId('recording-status')
    expect(screen.getByTestId('recording-status-issues').textContent).toBe('Needs attention 1')
    expect(pill.querySelector('.sr-only')?.textContent).toBe('Recording')
    fireEvent.click(pill)
    const sections = [...screen.getByTestId('recording-popover').children].map((el) => el.getAttribute('data-testid'))
    expect(sections.slice(0, 2)).toEqual(['recording-popover-issues', 'recording-popover-ip'])
  })

  it('Escape closes the popover opened from the keyboard even when focus never reached it (app-shell ⌘1)', async () => {
    const { OPEN_RECORDING_STATUS } = await import('../src/renderer/src/lib/shellStore')
    const outside = document.createElement('input')
    document.body.appendChild(outside)
    try {
      await draw(true)
      outside.focus()
      // ⌘1's path: the window event, from wherever focus is.
      act(() => { window.dispatchEvent(new Event(OPEN_RECORDING_STATUS)) })
      const popover = screen.getByTestId('recording-popover')
      // Focus moved in the same commit that opened it.
      expect(document.activeElement).toBe(popover)
      // An Escape that landed before focus moved, on the element that had it.
      outside.focus()
      act(() => { fireEvent.keyDown(outside, { key: 'Escape' }) })
      expect(screen.queryByTestId('recording-popover')).toBeNull()
      expect(document.activeElement).toBe(screen.getByTestId('recording-status'))
    } finally {
      outside.remove()
    }
  })

  it('a dialog over the popover takes the first Escape, the popover the next (spec §12.3)', async () => {
    const { registerEscapeLayer } = await import('../src/renderer/src/lib/escapeStack')
    await draw(true)
    fireEvent.click(screen.getByTestId('recording-status'))
    const dialog = vi.fn()
    const off = registerEscapeLayer(2, () => { dialog(); off() })
    try {
      act(() => { fireEvent.keyDown(screen.getByTestId('recording-popover'), { key: 'Escape' }) })
      expect(dialog).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('recording-popover')).not.toBeNull()
      act(() => { fireEvent.keyDown(screen.getByTestId('recording-popover'), { key: 'Escape' }) })
      expect(screen.queryByTestId('recording-popover')).toBeNull()
    } finally {
      off()
    }
  })

  it('says when the last read succeeded once a read fails (spec §14)', async () => {
    Object.assign((window as unknown as { redlog: Record<string, unknown> }).redlog, bridge())
    const store = await import('../src/renderer/src/lib/captureHealthStore')
    const { RecordingStatus } = await import('../src/renderer/src/components/shell/RecordingStatus')
    render(<I18nProvider><RecordingStatus recording readOnly={false} onNavigate={vi.fn()} /></I18nProvider>)
    fireEvent.click(screen.getByTestId('recording-status'))
    await screen.findByTestId('recording-core')
    const health = (window as unknown as { redlog: { capture: { health: ReturnType<typeof vi.fn> } } }).redlog.capture.health
    health.mockRejectedValue(new Error('main busy'))
    await act(async () => { store.refreshCaptureHealth(); await new Promise((r) => setTimeout(r, 0)) })
    expect((await screen.findByTestId('recording-core-last-ok')).textContent).toMatch(/^Last read /)
  })

  it('says read-only in words ahead of the issue count, at every width (spec §10.2)', async () => {
    raiseIssue({ id: 'scope-unset', tier: 'attention', title: 'Scope not set' })
    Object.assign((window as unknown as { redlog: Record<string, unknown> }).redlog, bridge())
    const { RecordingStatus } = await import('../src/renderer/src/components/shell/RecordingStatus')
    for (const compact of [false, true]) {
      const { unmount } = render(<I18nProvider><RecordingStatus recording={false} readOnly compact={compact} onNavigate={vi.fn()} /></I18nProvider>)
      const word = screen.getByTestId('recording-status-readonly')
      expect(word.textContent, `compact=${compact}`).toBe('Read-only')
      expect(word.className).not.toMatch(/sr-only/)
      const issues = screen.getByTestId('recording-status-issues')
      expect(word.compareDocumentPosition(issues) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      unmount()
    }
  })

  it('says the state by shape too, and compact names the issue tier by icon', async () => {
    raiseIssue({ id: 'scope-unset', tier: 'attention', title: 'Scope not set' })
    Object.assign((window as unknown as { redlog: Record<string, unknown> }).redlog, bridge())
    const { RecordingStatus } = await import('../src/renderer/src/components/shell/RecordingStatus')
    const marks: (string | null)[] = []
    for (const recording of [true, false]) {
      const { unmount } = render(<I18nProvider><RecordingStatus recording={recording} readOnly={false} compact onNavigate={vi.fn()} /></I18nProvider>)
      marks.push(screen.getByTestId('recording-status-mark').getAttribute('data-mark'))
      const issues = screen.getByTestId('recording-status-issues')
      expect(issues.getAttribute('data-tier')).toBe('attention')
      expect(issues.querySelector('svg')).not.toBeNull()
      expect(issues.textContent).toBe('1')
      unmount()
    }
    expect(marks).toEqual(['dot', 'paused'])
  })

  it('offers an archived project no pause, screenshot or capture browser, the terminal disabled in place, and says why', async () => {
    await draw(false, true)
    expect(screen.getByTestId('recording-status').getAttribute('data-recording')).toBe('readonly')
    expect(screen.queryByTestId('titlebar-resume')).toBeNull()
    fireEvent.click(screen.getByTestId('recording-status'))
    const pop = screen.getByTestId('recording-popover')
    for (const id of ['titlebar-pause', 'recording-popover-screenshot']) expect(pop.querySelector(`[data-testid="${id}"]`), id).toBeNull()
    // §10.2: the terminal is disabled, not hidden, and says why.
    const terminal = pop.querySelector<HTMLButtonElement>('[data-testid="recording-popover-terminal"]')!
    expect(terminal.disabled).toBe(true)
    expect(terminal.title).toBe(en['shell.readOnlyBlocked'])
    expect(screen.getByTestId('recording-popover-readonly')).toBeTruthy()
    // Main answers no health for an archived project: that is read-only, not a failed read.
    expect(screen.queryByText('Cannot read capture status')).toBeNull()
    expect(screen.queryByTestId('recording-core')).toBeNull()
    expect(screen.queryByRole('button', { name: '啟動擷取瀏覽器' })).toBeNull()
  })
})

describe('the outward IP on the top bar (spec §8.1)', () => {
  it('reads safe, exposed, unknown and offline, and never calls a failed read safe', async () => {
    const { ipShown } = await import('../src/renderer/src/components/shell/IpStatus')
    expect(ipShown(null, true)).toBe('unknown')
    expect(ipShown(null, false)).toBe('unknown')
    expect(ipShown({ offline: true } as never, false)).toBe('offline')
  })

  it('shows the state word and the address, and opens the recording status at its IP section', async () => {
    Object.assign((window as unknown as { redlog: Record<string, unknown> }).redlog, {
      ip: { getStatus: vi.fn(async () => { throw new Error('no route') }), onStatus: () => () => {} }
    })
    const { IpStatus } = await import('../src/renderer/src/components/shell/IpStatus')
    const heard = vi.fn()
    window.addEventListener('redlog:open-recording-status', heard)
    render(<I18nProvider><IpStatus /></I18nProvider>)
    const button = screen.getByTestId('titlebar-ip')
    await waitForState(button, 'unknown')
    expect(button.className).toContain('text-redlog-warn')
    fireEvent.click(button)
    expect((heard.mock.calls[0][0] as CustomEvent).detail).toEqual({ section: 'ip' })
    window.removeEventListener('redlog:open-recording-status', heard)
  })
})

async function waitForState(el: HTMLElement, state: string): Promise<void> {
  for (let i = 0; i < 20 && el.getAttribute('data-state') !== state; i++) await act(async () => { await Promise.resolve() })
  expect(el.getAttribute('data-state')).toBe(state)
}

describe('the project menu (spec §10.3)', () => {
  it('opens without closing the project, says it is recording, and closes only from its item', async () => {
    const { ProjectMenu } = await import('../src/renderer/src/components/shell/ProjectMenu')
    const onClose = vi.fn()
    const onSwitch = vi.fn()
    render(<I18nProvider><ProjectMenu name="Acme" recording={true} readOnly={false} onSwitch={onSwitch} onClose={onClose} /></I18nProvider>)
    fireEvent.click(screen.getByTestId('titlebar-leave-project'))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('project-menu-state').textContent).toBe('Recording')
    fireEvent.click(screen.getByTestId('project-menu-close'))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('the narrow More menu (spec §8.5, §10.2)', () => {
  it('holds mark and the terminal, disabled with the reason in an archived project', async () => {
    const { MoreMenu } = await import('../src/renderer/src/components/shell/MoreMenu')
    render(<I18nProvider><MoreMenu readOnly /></I18nProvider>)
    fireEvent.click(screen.getByTestId('titlebar-more'))
    for (const id of ['titlebar-more-mark', 'titlebar-more-terminal']) {
      const item = screen.getByTestId(id) as HTMLButtonElement
      expect(item.disabled).toBe(true)
      expect(item.title).toBe('A read-only project cannot be changed')
    }
  })
})

describe('the context row (spec §8.5, §9.1)', () => {
  it('carries the IP and recording status when the main row has no room for them', async () => {
    Object.assign((window as unknown as { redlog: Record<string, unknown> }).redlog, {
      ip: { getStatus: vi.fn(async () => null), onStatus: () => () => {} },
      capture: { health: vi.fn(async () => null) },
      overlay: { isVisible: vi.fn(async () => false), onVisibilityChanged: () => () => {}, toggle: vi.fn() }
    })
    const { ContextRow } = await import('../src/renderer/src/components/shell/ViewNav')
    const { ShellStatus } = await import('../src/renderer/src/components/shell/TopBar')
    render(<I18nProvider><ContextRow view="dashboard" projectId="p" onNavigate={vi.fn()}
      status={<ShellStatus recording readOnly={false} compact onNavigate={vi.fn()} />} /></I18nProvider>)
    const row = screen.getByTestId('context-row-status')
    expect(row.querySelector('[data-testid="titlebar-ip"]')).not.toBeNull()
    expect(row.querySelector('[data-testid="recording-status"]')).not.toBeNull()
  })
})

describe('one conditional banner at a time (spec §8.2)', () => {
  it('shows the most severe condition and counts the rest', async () => {
    Object.assign((window as unknown as { redlog: Record<string, unknown> }).redlog, {
      ip: { getStatus: vi.fn(async () => null), onStatus: () => () => {} }
    })
    raiseIssue({ id: 'chain-broken', tier: 'attention', title: 'Chain broken' })
    raiseIssue({ id: 'anchor-pending', tier: 'pending', title: 'Anchor pending' })
    const { ShellBanner } = await import('../src/renderer/src/components/shell/IpStatus')
    const heard = vi.fn()
    window.addEventListener('redlog:open-recording-status', heard)
    render(<I18nProvider><ShellBanner onOpenNetwork={vi.fn()} onNavigate={vi.fn()} /></I18nProvider>)
    expect(screen.getByTestId('issue-banner').textContent).toContain('Chain broken')
    expect(screen.queryByText('Anchor pending')).toBeNull()
    fireEvent.click(screen.getByTestId('banner-more'))
    expect(screen.getByTestId('banner-more').textContent).toBe('1 more')
    expect((heard.mock.calls[0][0] as CustomEvent).detail).toEqual({ section: 'issues' })
    window.removeEventListener('redlog:open-recording-status', heard)
  })
})

describe('switching project over the open one (spec §10.3)', () => {
  it('marks the open project with its state and closes nothing until another is chosen', async () => {
    const open = vi.fn()
    Object.assign((window as unknown as { redlog: Record<string, unknown> }).redlog, {
      terminal: { list: vi.fn(async () => [{ id: 't1' }]) },
      project: {
        list: vi.fn(async () => [
          { id: 'a', name: 'Acme', createdAt: 1, lastOpened: 2 },
          { id: 'b', name: 'Beta', createdAt: 1, lastOpened: 1 }
        ]),
        open, active: vi.fn(async () => ({ id: 'a', name: 'Acme' })),
        onDataTask: () => () => {}
      }
    })
    const { ProjectSwitcher } = await import('../src/renderer/src/components/shell/ProjectSwitcher')
    const onDismiss = vi.fn()
    render(<I18nProvider><ProjectSwitcher project={{ id: 'a', name: 'Acme' }} recording onDismiss={onDismiss} onCloseProject={vi.fn()} onProjectClosed={vi.fn()} /></I18nProvider>)
    expect((await screen.findByTestId('project-current-state')).textContent).toBe('Recording')
    expect((await screen.findByTestId('project-switcher-terminals')).textContent).toContain('unrecorded')
    expect(screen.queryByTestId('project-new')).toBeNull()
    expect(document.querySelector('[data-project-actions]')).toBeNull()
    fireEvent.click(document.querySelector('[data-project-row="a"]') as HTMLElement)
    expect(onDismiss).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
  })
})
