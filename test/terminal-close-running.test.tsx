// @vitest-environment jsdom
//
// D13 (#870): closing a terminal tab asks first only while a command is
// running in it. The running state comes from the shell events the tab already
// listens to; an idle or exited tab closes at once, as before.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ConfirmDialogContainer } from '../src/renderer/src/components/ConfirmDialog'
import { ToastContainer } from '../src/renderer/src/components/Toast'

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
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { findNext(): void {} findPrevious(): void {} } }))

type Cast = { recording: boolean; castTruncated: boolean; paused: boolean }
const castHandlers = new Map<string, (s: Cast) => void>()
const exitHandlers = new Map<string, () => void>()
let batch: (events: unknown[]) => void = () => {}
const spawn = vi.fn()
const kill = vi.fn()

function install(): void {
  exitHandlers.clear(); castHandlers.clear()
  spawn.mockReset(); kill.mockReset()
  spawn.mockImplementation(async () => ({ pid: 4242, recording: true, castTruncated: false, paused: false, hookSourced: true, shell: '/bin/zsh' }))
  ;(window as unknown as { redlog: unknown }).redlog = {
    terminal: {
      list: vi.fn(async () => []),
      shells: vi.fn(async () => []), spawn, write: vi.fn(), resize: vi.fn(), kill,
      onData: () => () => {},
      onExit: (id: string, cb: () => void) => { exitHandlers.set(id, cb); return () => {} },
      onCastState: (id: string, cb: (s: Cast) => void) => { castHandlers.set(id, cb); return () => {} }
    },
    events: { onNewBatch: (cb: (e: unknown[]) => void) => { batch = cb; return () => {} } },
    ui: { contextMenu: vi.fn() }
  }
}
const tid = (): string => spawn.mock.calls[spawn.mock.calls.length - 1][0] as string

beforeEach(() => {
  window.localStorage.setItem('redlog-locale', 'en')
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0 })
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
  install()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear() })

async function mount(): Promise<void> {
  const { default: TerminalView } = await import('../src/renderer/src/components/TerminalView')
  render(<I18nProvider><TerminalView /><ConfirmDialogContainer /><ToastContainer /></I18nProvider>)
  await screen.findByTestId('terminal-tab')
  await waitFor(() => expect(spawn).toHaveBeenCalled())
}
const ev = (subtype: string, terminalId: string, extra: Record<string, unknown> = {}): unknown =>
  ({ agentType: 'shell', data: { source: 'builtin-terminal', subtype, terminalId, ...extra } })
const start = (id: string, command = 'nmap -sS 10.0.0.0/24'): unknown => ev('command_start', id, { command })
const send = (...events: unknown[]): void => { act(() => batch(events)) }
const closeBtn = (): HTMLElement => screen.getByRole('button', { name: 'Close terminal tab' })
const dialog = (): HTMLElement | null => screen.queryByRole('dialog')
const tabCount = (): number => screen.queryAllByTestId('terminal-tab').length
const chord = (): void => { fireEvent.keyDown(window, { key: 'w', metaKey: true }) }

it('closes an idle live tab at once, with the toast and no dialog', async () => {
  await mount()
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
  expect(tabCount()).toBe(0)
  expect(await screen.findByText(/^Closed /)).toBeTruthy()
})

it('asks first while a command runs, and names the command', async () => {
  await mount()
  send(start(tid(), 'nmap -sS 10.0.0.0/24'))
  fireEvent.click(closeBtn())
  const d = await screen.findByRole('dialog')
  expect(d.textContent).toContain('nmap -sS 10.0.0.0/24')
  expect(kill).not.toHaveBeenCalled()
  expect(tabCount()).toBe(1)
})

it('confirm closes the tab as before: kill once, tab gone, toast with Undo', async () => {
  await mount()
  send(start(tid()))
  fireEvent.click(closeBtn())
  fireEvent.click(await screen.findByRole('button', { name: 'Close tab' }))
  await waitFor(() => expect(tabCount()).toBe(0))
  expect(kill).toHaveBeenCalledTimes(1)
  expect(dialog()).toBeNull()
  expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy()
})

it('cancel leaves the tab and the command alone', async () => {
  await mount()
  send(start(tid()))
  fireEvent.click(closeBtn())
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(dialog()).toBeNull())
  expect(kill).not.toHaveBeenCalled()
  expect(tabCount()).toBe(1)
})

it('Escape leaves the tab and the command alone', async () => {
  await mount()
  send(start(tid()))
  fireEvent.click(closeBtn())
  await screen.findByRole('dialog')
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(dialog()).toBeNull())
  expect(kill).not.toHaveBeenCalled()
  expect(tabCount()).toBe(1)
})

it('closes at once again after command_end', async () => {
  await mount()
  send(start(tid()))
  send(ev('command_end', tid(), { exit_code: 0, cwd: '/x' }))
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})

it('closes at once again after command_boundary', async () => {
  await mount()
  send(start(tid()))
  send(ev('command_boundary', tid(), { reason: 'project-switched' }))
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})

it('ignores a command running in another terminal', async () => {
  await mount()
  send(start('term-somebody-else'))
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})

it('start then end in one batch is not running; end then start is', async () => {
  await mount()
  send(start(tid()), ev('command_end', tid(), { exit_code: 0 }))
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
  cleanup(); install()
  await mount()
  send(ev('command_end', tid(), { exit_code: 0 }), start(tid()))
  fireEvent.click(closeBtn())
  await screen.findByRole('dialog')
  expect(kill).not.toHaveBeenCalled()
})

it('a shell that exits while a command runs closes at once', async () => {
  await mount()
  send(start(tid()))
  act(() => exitHandlers.get(tid())!())
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})

it('a restarted tab does not inherit the old command', async () => {
  await mount()
  send(start(tid()))
  act(() => exitHandlers.get(tid())!())
  fireEvent.click(screen.getByRole('button', { name: /Restart/i }))
  await waitFor(() => expect(spawn).toHaveBeenCalledTimes(2))
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})

it('the close-tab chord goes through the same dialog', async () => {
  await mount()
  send(start(tid()))
  chord()
  await screen.findByRole('dialog')
  expect(kill).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Close tab' }))
  await waitFor(() => expect(kill).toHaveBeenCalledTimes(1))
})

it('the chord on an idle tab still closes at once', async () => {
  await mount()
  chord()
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})

const cast = (paused: boolean): void => { act(() => castHandlers.get(tid())!({ recording: !paused, castTruncated: false, paused })) }

it('forgets a running command when recording is paused: the end may have been dropped', async () => {
  await mount()
  send(start(tid()))
  cast(true)
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})

it('a command_start that arrives while paused is not remembered', async () => {
  await mount()
  cast(true)
  send(start(tid()))
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})

it('asks again for a command started after recording resumes', async () => {
  await mount()
  send(start(tid()))
  cast(true)
  cast(false)
  send(start(tid(), 'sqlmap -u http://t'))
  fireEvent.click(closeBtn())
  expect((await screen.findByRole('dialog')).textContent).toContain('sqlmap -u http://t')
  expect(kill).not.toHaveBeenCalled()
})

it('a command_start with no command text is nothing known, so the tab closes at once', async () => {
  await mount()
  send(start(tid(), ''))
  fireEvent.click(closeBtn())
  expect(dialog()).toBeNull()
  expect(kill).toHaveBeenCalledTimes(1)
})
