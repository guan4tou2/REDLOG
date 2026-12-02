// @vitest-environment jsdom
//
// The pane holds back what a freshly spawned shell prints before RedLog's own
// setup line has cleared the screen. Adopted panes, panes that take no hook and
// panes whose shell ended are never held. xterm is a recording double.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { SETUP_HOLD_LIMIT_MS } from '../src/renderer/src/lib/terminalSetupHold'

const drawn: string[] = []
const platformState = vi.hoisted(() => ({ win: false }))
vi.mock('../src/renderer/src/lib/platform', async (orig) => {
  const real = await orig<typeof import('../src/renderer/src/lib/platform')>()
  return { ...real, get isWindows() { return platformState.win } }
})
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    element = document.createElement('div'); cols = 80; rows = 24; options: Record<string, unknown> = {}
    loadAddon(): void {} attachCustomKeyEventHandler(): void {} open(parent: HTMLElement): void { parent.appendChild(this.element) }
    write(data: string, cb?: () => void): void { drawn.push(data); writeAcks.push(cb); cb?.() }
    onData(h: (d: string) => void): { dispose(): void } { typed.push(h); return { dispose() {} } } onResize(): { dispose(): void } { return { dispose() {} } }
    focus(): void {} dispose(): void {} hasSelection(): boolean { return false }
  }
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { findNext(): void {} findPrevious(): void {} } }))

const SETUP = ' source "/x/hooks/shell-zsh-hook.zsh" >/dev/null 2>&1; clear\r\n'
const CLEAR = '\x1b[H\x1b[2J'
const typed: Array<(d: string) => void> = []
const writeAcks: Array<(() => void) | undefined> = []
const dataHandlers = new Map<string, (d: string) => void>()
const exitHandlers = new Map<string, () => void>()
const ack = vi.fn()
let live: unknown[] = []
let spawnImpl: () => Promise<unknown>

function install(): void {
  drawn.length = 0; writeAcks.length = 0; typed.length = 0; platformState.win = false; dataHandlers.clear(); exitHandlers.clear(); ack.mockReset()
  spawnImpl = async () => ({ pid: 4242, recording: true, castTruncated: false, paused: false, hookSourced: true, shell: '/bin/zsh' })
  ;(window as unknown as { redlog: unknown }).redlog = {
    terminal: {
      list: vi.fn(async () => live), shells: vi.fn(async () => []),
      spawn: vi.fn(() => spawnImpl()), write: vi.fn(), resize: vi.fn(), kill: vi.fn(), ack,
      onData: (id: string, cb: (d: string) => void) => { dataHandlers.set(id, cb); return () => {} },
      onExit: (id: string, cb: () => void) => { exitHandlers.set(id, cb); return () => {} },
      onCastState: () => () => {}
    },
    events: { onNewBatch: () => () => {} },
    ui: { contextMenu: vi.fn() }
  }
}
beforeEach(() => {
  window.localStorage.setItem('redlog-locale', 'en')
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0 })
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
  live = []
  install()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.localStorage.clear() })

async function mount(): Promise<string> {
  const { default: TerminalView } = await import('../src/renderer/src/components/TerminalView')
  render(<I18nProvider><TerminalView /></I18nProvider>)
  await screen.findByTestId('terminal-tab')
  await waitFor(() => expect(dataHandlers.size).toBe(1))
  await act(async () => { await Promise.resolve() })
  return [...dataHandlers.keys()][0]
}
const feed = (id: string, ...chunks: string[]): void => { act(() => { chunks.forEach((c) => dataHandlers.get(id)!(c)) }) }
const total = (...chunks: string[]): number => chunks.join('').length
const ackedChars = (): number => ack.mock.calls.reduce((n, c) => n + (c[1] as number), 0)

it('a fresh hooked pane draws nothing before the clear, then the clear and the prompt', async () => {
  const id = await mount()
  feed(id, SETUP, CLEAR, 'prompt % ')
  expect(drawn.join('')).toBe(CLEAR + 'prompt % ')
})

it('input typed while the hold is active reaches terminal.write unchanged and in order', async () => {
  const id = await mount()
  feed(id, SETUP)
  expect(drawn).toEqual([])
  for (const k of ['l', 's', '\r']) typed.forEach((h) => h(k))
  const w = (window as unknown as { redlog: { terminal: { write: ReturnType<typeof vi.fn> } } }).redlog.terminal.write
  expect(w.mock.calls).toEqual([[id, 'l'], [id, 's'], [id, '\r']])
})

it('acknowledges every byte it holds back (the pty must not stall)', async () => {
  const id = await mount()
  const big = 'y'.repeat(20000)
  feed(id, SETUP, big)
  expect(ackedChars()).toBeGreaterThanOrEqual(total(SETUP, big) - 4096)
  expect(drawn.join('')).toBe('')
})

it('a clear split across two chunks still ends the hold', async () => {
  const id = await mount()
  feed(id, SETUP, '\x1b[H\x1b[', '2J', 'prompt % ')
  expect(drawn.join('')).toBe('\x1b[H\x1b[2J' + 'prompt % ')
})

it('without a clear, everything is drawn in order once the limit passes', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const id = await mount()
  feed(id, SETUP, 'prompt % ')
  expect(drawn).toEqual([])
  act(() => { vi.advanceTimersByTime(SETUP_HOLD_LIMIT_MS) })
  expect(drawn.join('')).toBe(SETUP + 'prompt % ')
})

it('shell exit before the clear draws what was held, then the exit line', async () => {
  const id = await mount()
  feed(id, SETUP, 'boom')
  act(() => exitHandlers.get(id)!())
  expect(drawn[0]).toBe(SETUP + 'boom')
  expect(drawn.join('')).toContain('[process exited]')
})

it('a spawn failure draws what was held', async () => {
  spawnImpl = () => Promise.reject(new Error('no pty'))
  const id = await mount()
  feed(id, 'early')
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(drawn.join('')).toBe('early')
})

it('a pane that takes no hook draws what was held and does not hold later data', async () => {
  let resolve!: (v: unknown) => void
  spawnImpl = () => new Promise((r) => { resolve = r })
  const id = await mount()
  feed(id, 'early ')
  expect(drawn).toEqual([])
  await act(async () => { resolve({ pid: 9, recording: true, castTruncated: false, paused: false, hookSourced: false, shell: '/bin/fish' }) })
  expect(drawn.join('')).toBe('early ')
  feed(id, 'later')
  expect(drawn.join('')).toBe('early later')
})

it('on Windows a fresh pane is not held: each chunk is drawn as it arrives and acknowledged after it is written', async () => {
  platformState.win = true
  const id = await mount()
  const big = 'z'.repeat(20000)
  feed(id, SETUP)
  expect(drawn).toEqual([SETUP])
  feed(id, big)
  expect(drawn).toEqual([SETUP, big])
  expect(writeAcks.every((cb) => typeof cb === 'function')).toBe(true)
  expect(ackedChars()).toBeGreaterThanOrEqual(total(SETUP, big) - 4096)
})

it('an adopted pane never holds anything', async () => {
  live = [{ id: 'term-live', pid: 77, recording: true, castTruncated: false, paused: false }]
  await mount()
  feed('term-live', 'replayed scrollback', 'more')
  expect(drawn.join('')).toBe('replayed scrollbackmore')
})

it('data after the first clear, including a later clear, is drawn as it comes', async () => {
  const id = await mount()
  feed(id, SETUP + CLEAR + '% ')
  feed(id, 'ls\r\n', CLEAR + '% ')
  expect(drawn.join('')).toBe(CLEAR + '% ' + 'ls\r\n' + CLEAR + '% ')
})
