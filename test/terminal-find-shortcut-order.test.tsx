// @vitest-environment jsdom
//
// One ⌘F / Ctrl+F opens exactly one search, whichever window keydown listener
// was added first. The app's shortcut table binds it (`app:findInPage`: cancel
// the key, send `redlog:find-in-page` to the page's filter), and so does
// TerminalView (its buffer search), which skips a cancelled key. With focus in
// a terminal outside xterm's own textarea, the search opened only when the
// Terminal's listener happened to run first: the Linux package smoke of
// e2e/terminal-session-rotation.spec.ts waited 30 s for it (#295 at 10bf69bf).
// The order is the order the effects last ran in, so each case adds the app's
// listener first.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { useAppShortcuts } from '../src/renderer/src/hooks/useAppShortcuts'

type Listener = (e: { resultIndex: number; resultCount: number }) => void
const addons: Array<{ listeners: Listener[]; findResult: boolean; calls: Array<[string, string, unknown]> }> = []

vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    element = document.createElement('div'); cols = 80; rows = 24; options: Record<string, unknown> = {}
    loadAddon(): void {} attachCustomKeyEventHandler(): void {} open(parent: HTMLElement): void { parent.appendChild(this.element) }
    write(): void {} onData(): { dispose(): void } { return { dispose() {} } } onResize(): { dispose(): void } { return { dispose() {} } }
    focus(): void {} dispose(): void {} hasSelection(): boolean { return false }
  }
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }))
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    listeners: Listener[] = []; findResult = true; calls: Array<[string, string, unknown]> = []
    constructor() { addons.push(this) }
    findNext(q: string, o: unknown): boolean { this.calls.push(['next', q, o]); return this.findResult }
    findPrevious(q: string, o: unknown): boolean { this.calls.push(['prev', q, o]); return this.findResult }
    clearDecorations(): void {}
    onDidChangeResults(l: Listener): { dispose(): void } {
      this.listeners.push(l)
      return { dispose: () => { this.listeners = this.listeners.filter((x) => x !== l) } }
    }
  }
}))

beforeEach(() => {
  addons.length = 0
  window.localStorage.setItem('redlog-locale', 'en')
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0 })
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
  ;(window as unknown as { redlog: unknown }).redlog = {
    terminal: {
      list: vi.fn(async () => []), shells: vi.fn(async () => []),
      spawn: vi.fn(async () => ({ pid: 1, recording: true, castTruncated: false, paused: false, hookSourced: false, shell: '/bin/sh' })),
      write: vi.fn(), resize: vi.fn(), kill: vi.fn(),
      onData: () => () => {}, onExit: () => () => {}, onCastState: () => () => {}
    },
    events: { onNewBatch: () => () => {} },
    ui: { contextMenu: vi.fn() }
  }
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear() })

function AppShortcuts(): null {
  useAppShortcuts({ id: 'p', name: 'P' }, 'feed' as never, () => {}, () => {}, (k) => k, () => {})
  return null
}

/** The page's own filter, as the Feed's: counts each find-in-page it is sent. */
function usePageFind(): { calls: number; dispose: () => void } {
  const seen = { calls: 0, dispose: () => {} }
  const on = (): void => { seen.calls++ }
  window.addEventListener('redlog:find-in-page', on)
  seen.dispose = () => window.removeEventListener('redlog:find-in-page', on)
  return seen
}

const press = (target: Element): void => { fireEvent.keyDown(target, { key: 'f', ctrlKey: true, metaKey: true }) }
const searchBox = (): HTMLElement | null => screen.queryByPlaceholderText(/Search terminal buffer/)

async function mount(drawer: boolean): Promise<void> {
  const { default: TerminalView } = await import('../src/renderer/src/components/TerminalView')
  function Drawer(): JSX.Element {
    const section = useRef<HTMLElement | null>(null)
    return <section ref={section} tabIndex={-1} data-testid="terminal-drawer"><TerminalView keyScope={section} /></section>
  }
  // The app's effect runs first: its listener is added first, and runs first.
  render(<I18nProvider><AppShortcuts /><button data-testid="page-button">page</button>{drawer ? <Drawer /> : <TerminalView />}</I18nProvider>)
  await waitFor(() => expect(addons.length).toBeGreaterThan(0))
  await waitFor(() => expect(screen.getByTestId('terminal-tabs').querySelector('button')).toBeTruthy())
}

it('opens the buffer search, and only it, from a pane on its own', async () => {
  const page = usePageFind()
  try {
    await mount(false)
    const inside = screen.getByTestId('terminal-tabs').querySelector('button') as HTMLElement
    inside.focus()
    press(inside)
    expect(await screen.findByPlaceholderText(/Search terminal buffer/, undefined, { timeout: 1000 })).toBeTruthy()
    expect(page.calls).toBe(0)
  } finally { page.dispose() }
})

it('opens the buffer search, and only it, from the drawer', async () => {
  const page = usePageFind()
  try {
    await mount(true)
    const section = screen.getByTestId('terminal-drawer')
    section.focus()
    press(section)
    expect(await screen.findByPlaceholderText(/Search terminal buffer/, undefined, { timeout: 1000 })).toBeTruthy()
    expect(page.calls).toBe(0)
  } finally { page.dispose() }
})

it('leaves ⌘F to the page when focus is outside the terminal', async () => {
  for (const drawer of [false, true]) {
    const page = usePageFind()
    try {
      await mount(drawer)
      const button = screen.getByTestId('page-button')
      button.focus()
      press(button)
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
      expect(page.calls).toBe(1)
      expect(searchBox()).toBeNull()
    } finally { page.dispose(); cleanup() }
  }
})
