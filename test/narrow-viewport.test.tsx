// @vitest-environment jsdom
//
// #298. At the window's 800px floor with the shell zoomed to 150%, the page had
// 592 layout pixels and the main sidebar plus Settings' 212px category column
// took two thirds of them: the Scope editor was below the fold, with no
// scrollbar to say so. UI v2 removed the sidebar; narrow, the view tabs move
// to the context row.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ContextRow } from '../src/renderer/src/components/shell/ViewNav'
import Settings from '../src/renderer/src/components/Settings'
import { ExportMenu } from '../src/renderer/src/components/ExportMenu'
import { LaunchBrowserButton } from '../src/renderer/src/components/DashboardView'
import { useNarrowViewport } from '../src/renderer/src/hooks/useNarrowViewport'

const WIDE = 1280
const NARROW = 600

function resizeTo(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  act(() => { window.dispatchEvent(new Event('resize')) })
}

const CONFIG = {
  engagement: { id: 'proj-a', name: 'A' },
  operator: { id: 'op' },
  overlay: {},
  optionalCapture: {},
  screenshot: {},
  processMonitor: {},
  connectionMonitor: {},
  fileWatcher: {},
  scope: { targets: [], excludeTargets: [], personalDomains: [] }
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('redlog-locale', 'zh-TW')
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: WIDE })
  const fallback = (): unknown => new Proxy({}, {
    get: (_t, prop: string) => (prop.startsWith('on') ? () => () => {} : async () => null)
  })
  const known: Record<string, unknown> = {
    platform: 'win32',
    events: { getCount: vi.fn(async () => 0), onNewBatch: () => () => {} },
    loot: { getCount: vi.fn(async () => 0), rules: async () => [] },
    chain: { length: vi.fn(async () => 0) },
    scope: { getObservationCount: vi.fn(async () => 0), isConfigured: vi.fn(async () => true) },
    config: { get: async () => structuredClone(CONFIG), save: async () => true },
    targetContext: { get: vi.fn(async () => null), onChange: () => () => {}, set: vi.fn() },
    project: { active: async () => ({ id: 'proj-a', name: 'A' }), close: async () => {} },
    hooks: { detect: async () => [], install: async () => ({ success: true, message: '' }) },
    plugins: { list: async () => [], eventTypes: async () => [] },
    operators: { list: async () => [] }
  }
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy(known, {
    get: (target, prop: string) => (prop in target ? target[prop] : fallback())
  })
})
afterEach(() => { cleanup(); localStorage.clear() })

describe('useNarrowViewport', () => {
  it('is false with room, true without, and follows a resize both ways', () => {
    const { result } = renderHook(() => useNarrowViewport())
    expect(result.current).toBe(false)
    resizeTo(NARROW)
    expect(result.current).toBe(true)
    resizeTo(WIDE)
    expect(result.current).toBe(false)
  })

  it('counts the body zoom: the same window is narrower when drawn larger', () => {
    // 800 / 0.9 = 889 layout pixels at the default; 800 / 1.26 = 635 at the
    // largest UI scale, which is below the line.
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 800 })
    expect(renderHook(() => useNarrowViewport()).result.current).toBe(false)
    document.body.style.zoom = '1.26'
    try {
      expect(renderHook(() => useNarrowViewport()).result.current).toBe(true)
    } finally {
      document.body.style.zoom = ''
    }
  })
})

// UI v2 (§28.1): there is no sidebar. Narrow, the three views leave the
// 44px main row for the 34px context row, still reachable by name.
describe('the view tabs in a narrow layout', () => {
  const draw = (view = 'search'): void => {
    render(<I18nProvider><ContextRow view={view} projectId="p1" onNavigate={vi.fn()} /></I18nProvider>)
  }

  it('keeps the views on the main row when there is room: the Feed context row holds only the filter', () => {
    draw()
    const row = screen.getByTestId('context-row')
    expect(row.querySelector('[data-view-btn]')).toBeNull()
    expect(row.querySelector('[data-testid="filter-bar"]')).not.toBeNull()
  })

  it('carries the three views in the context row when narrow', () => {
    resizeTo(NARROW)
    draw()
    const row = screen.getByTestId('context-row')
    expect([...row.querySelectorAll('[data-view-btn]')].map((b) => b.getAttribute('data-view-btn'))).toEqual(['search', 'targets', 'timeline'])
    expect(row.textContent).toContain('紀錄')
  })

  // UI v2 PR 3a: Targets' old pages are places inside its view, so the
  // context row carries the views alone, with Targets current.
  it('shows the views, and no Targets page tabs, when narrow on a Targets place', () => {
    resizeTo(NARROW)
    draw('http_history')
    const row = screen.getByTestId('context-row')
    expect(row.querySelector('[role="tab"]')).toBeNull()
    expect(row.querySelector('nav [data-view-btn="targets"]')?.getAttribute('aria-current')).toBe('page')
  })
})

// #360: at 800 x 500 and 200% zoom (400 x 250 viewport, 444 x 278 layout
// pixels) the wrapped context row took the whole window. Short, it keeps to
// one line and scrolls sideways; the IP and recording status stay beside it,
// outside the scroll box, so the recording popover is never clipped by it.
const sizeTo = (width: number, height: number): void => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height })
  act(() => { window.dispatchEvent(new Event('resize')) })
}
const wrappingIn = (root: Element): string[] => [...root.querySelectorAll<HTMLElement>('*')]
  .filter((el) => /(^|\s)flex-wrap(\s|$)/.test(el.className?.toString() ?? ''))
  .map((el) => el.getAttribute('data-testid') ?? el.getAttribute('role') ?? el.tagName)

describe('the context row in a short window (#360)', () => {
  afterEach(() => sizeTo(WIDE, 768))
  const draw = (view: string, status = false): HTMLElement => {
    render(<I18nProvider><ContextRow view={view} projectId="p1" onNavigate={vi.fn()} status={status ? <span data-testid="probe-status">IP</span> : undefined} /></I18nProvider>)
    return screen.getByTestId('context-row')
  }

  for (const view of ['search', 'http_history', 'timeline']) {
    it(`keeps ${view}'s row to one scrolled line at 800 x 500 and 200%`, () => {
      sizeTo(400, 250)
      const row = draw(view, true)
      expect(row.getAttribute('data-one-line')).toBe('true')
      expect(row.classList.contains('rl-row-scroll')).toBe(true)
      expect(row.classList.contains('flex-nowrap')).toBe(true)
      expect(wrappingIn(row)).toEqual([])
      // The status is beside the scroll box, not in it, and does not wrap.
      const status = screen.getByTestId('context-row-status')
      expect(row.contains(status)).toBe(false)
      expect(status.classList.contains('flex-wrap')).toBe(false)
    })
  }

  it('wraps as before at 1440 x 900 and at 800 x 500 with no zoom', () => {
    for (const [w, h] of [[1440, 900], [800, 500]] as const) {
      sizeTo(w, h)
      const row = draw('http_history')
      expect(row.getAttribute('data-one-line'), `${w}x${h}`).toBeNull()
      expect(row.classList.contains('flex-wrap'), `${w}x${h}`).toBe(true)
      cleanup()
    }
  })
})

// UI v2 spec §3.3f and §8.5: the Settings sheet has the five sections in a rail
// beside the section on screen from 960 layout pixels; below that the rail
// becomes one picker above it. Every group is one choice away at both widths.
describe('the Settings sheet at each width', () => {
  const draw = (request: { page: 'scope' | 'about' } | null): void => {
    render(<I18nProvider><Settings request={request} /></I18nProvider>)
  }
  const ready = async (): Promise<void> => {
    await waitFor(() => expect(document.querySelector('[data-testid="settings-load-failed"]')).toBeNull())
    await waitFor(() => expect(document.querySelector('[data-testid="settings-content"]')).not.toBeNull())
  }
  const ALL = ['scope', 'retention', 'network', 'hooks', 'browser', 'captureControl', 'agents', 'plugins', 'general', 'about']

  it('opens on section 1 beside a rail of five sections when there is room', async () => {
    draw(null)
    await ready()
    const rail = screen.getByTestId('settings-rail')
    for (const heading of ['1. 專案與範圍', '2. 網路', '3. 擷取與終端機', '4. 插件與 AI', '5. 本機、HUD 與關於']) expect(within(rail).getByText(heading)).toBeTruthy()
    for (const id of ALL) expect(rail.querySelector(`[data-settings-page="${id}"]`), id).not.toBeNull()
    expect(screen.getByTestId('settings-content').getAttribute('data-section')).toBe('project')
    expect(screen.queryByTestId('settings-section-select')).toBeNull()
    // No action words on a rail link (2026-11-18, settings brief A2).
    expect(rail.textContent).not.toMatch(/管理|前往範圍設定|查看/)
  })

  it('puts every group in one picker under 960 px, and the picker moves the section', async () => {
    resizeTo(NARROW)
    draw(null)
    await ready()
    expect(screen.queryByTestId('settings-rail')).toBeNull()
    const select = screen.getByTestId('settings-section-select') as HTMLSelectElement
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toHaveLength(5)
    expect([...select.options].map((o) => o.value)).toEqual(ALL)
    fireEvent.change(select, { target: { value: 'about' } })
    expect(screen.getByTestId('settings-content').getAttribute('data-section')).toBe('machine')
  })

  it('lands on the group a link asked for, inside its section', async () => {
    draw({ page: 'about' })
    await ready()
    const content = screen.getByTestId('settings-content')
    expect(content.getAttribute('data-section')).toBe('machine')
    expect(content.getAttribute('data-page')).toBe('about')
    expect(content.querySelector('[data-settings-group="general"]')).not.toBeNull()
  })

  it('shows one search result list in place of the section', async () => {
    draw(null)
    await ready()
    fireEvent.change(screen.getByLabelText('搜尋設定…'), { target: { value: '範圍' } })
    await waitFor(() => {
      const results = screen.getByTestId('settings-search-results')
      expect(results.textContent).toContain('範圍')
      expect(results.querySelectorAll('button').length).toBeGreaterThan(0)
      expect(screen.getByTestId('settings-content').querySelector('[data-settings-group]')).toBeNull()
    })
  })
})

// The two title-bar controls with words on them give way first when the strip
// runs short, and keep their names for anything that is not looking at them.
describe('the title bar in a narrow layout', () => {
  const textOf = (el: HTMLElement): string => (el.textContent ?? '').trim()

  it('shows Export and Launch browser with their words when there is room', () => {
    render(
      <I18nProvider>
        <ExportMenu totalCount={1} />
        <LaunchBrowserButton onNavigate={vi.fn()} />
      </I18nProvider>
    )
    expect(textOf(screen.getByLabelText('匯出'))).toBe('匯出')
    expect(screen.getByRole('button', { name: '啟動擷取瀏覽器' })).toBeTruthy()
  })

  it('reduces both to icons that are still named and still say what they do', () => {
    resizeTo(NARROW)
    render(
      <I18nProvider>
        <ExportMenu totalCount={1} />
        <LaunchBrowserButton onNavigate={vi.fn()} />
      </I18nProvider>
    )
    const exportButton = screen.getByLabelText('匯出')
    expect(textOf(exportButton)).toBe('')
    expect(exportButton.getAttribute('title')).toBe('匯出')
    // Opening it is unchanged.
    fireEvent.click(exportButton)
    expect(exportButton.getAttribute('aria-expanded')).toBe('true')

    const launch = screen.getByRole('button', { name: '啟動擷取瀏覽器' })
    expect(textOf(launch)).toBe('')
    expect(launch.getAttribute('title')).toContain('啟動擷取瀏覽器')
  })
})
