// @vitest-environment jsdom
//
// UI v2 P1-6: the bottom dock holds the terminal and the session replay as two
// tabs. The Replay tab exists only while a replay is loaded, Escape closes
// neither, and an archived project draws the terminal disabled.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { BottomDock } from '../src/renderer/src/components/shell/BottomDock'
import { _getShellState, _resetShellState, closeTerminalDrawer, openTerminalDrawer, setProjectReadOnly, toggleTerminalDrawer } from '../src/renderer/src/lib/shellStore'
import { replayStore } from '../src/renderer/src/lib/replayStore'
import en from '../src/renderer/src/i18n/en.json'

const mounts = { terminal: 0, player: 0 }

// A terminal with tabs of its own, so a remount would show: it starts at one.
vi.mock('../src/renderer/src/components/TerminalView', () => ({
  default: function FakeTerminal(): JSX.Element {
    const [tabs, setTabs] = useState(1)
    useEffect(() => { mounts.terminal++ }, [])
    return <div><span data-testid="term-tabs">{tabs}</span><button type="button" data-testid="term-new" onClick={() => setTabs((n) => n + 1)}>new</button></div>
  }
}))
vi.mock('../src/renderer/src/components/SessionReplayPlayer', () => ({
  SessionReplayPlayer: function FakePlayer(): JSX.Element {
    useEffect(() => { mounts.player++ }, [])
    return <div data-testid="replay-player" />
  }
}))

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('redlog-locale', 'en')
  _resetShellState()
  mounts.terminal = 0
  mounts.player = 0
})
afterEach(() => { act(() => { replayStore.close() }); cleanup() })

const dock = (): void => { render(<I18nProvider><BottomDock /></I18nProvider>) }
const terminal = (): HTMLElement | null => screen.queryByTestId('terminal-drawer')
const replay = (): HTMLElement | null => screen.queryByTestId('replay-panel')
const openReplay = (): void => { act(() => { replayStore.open({ events: [], truncated: false }) }) }

describe('the bottom dock', () => {
  it('draws nothing until the terminal or a replay is asked for', () => {
    dock()
    expect(screen.queryByTestId('bottom-dock')).toBeNull()
  })

  it('opening a replay while the dock shows Terminal switches to Replay, and the terminal keeps its tabs on the way back', async () => {
    dock()
    act(() => { openTerminalDrawer() })
    await screen.findByTestId('term-tabs')
    fireEvent.click(screen.getByTestId('term-new'))
    expect(screen.getByTestId('term-tabs').textContent).toBe('2')
    expect(screen.queryByTestId('dock-tab-replay')).toBeNull()

    openReplay()
    await screen.findByTestId('replay-player')
    expect(screen.getByTestId('dock-tab-replay').getAttribute('aria-selected')).toBe('true')
    expect(replay()!.hidden).toBe(false)
    expect(terminal()!.hidden).toBe(true)

    fireEvent.click(screen.getByTestId('dock-tab-terminal'))
    expect(terminal()!.hidden).toBe(false)
    expect(replay()!.hidden).toBe(true)
    expect(screen.getByTestId('term-tabs').textContent).toBe('2')
    expect(mounts.terminal).toBe(1)
    // And the replay was not restarted by the switch either.
    fireEvent.click(screen.getByTestId('dock-tab-replay'))
    expect(mounts.player).toBe(1)
  })

  it('⌘7 on the Replay tab shows the terminal instead of closing the dock', async () => {
    dock()
    act(() => { openTerminalDrawer() })
    openReplay()
    await screen.findByTestId('replay-player')
    act(() => { toggleTerminalDrawer() })
    expect(_getShellState().drawerOpen).toBe(true)
    expect(_getShellState().dockTab).toBe('terminal')
    act(() => { toggleTerminalDrawer() })
    expect(_getShellState().drawerOpen).toBe(false)
  })

  it('a dock opened for a replay spawns no shell, and closes with the replay', async () => {
    dock()
    openReplay()
    await screen.findByTestId('replay-player')
    expect(terminal()).toBeNull()
    expect(mounts.terminal).toBe(0)
    fireEvent.click(screen.getByTestId('dock-replay-close'))
    expect(screen.queryByTestId('dock-tab-replay')).toBeNull()
    expect(screen.queryByTestId('bottom-dock')).toBeNull()
    expect(mounts.terminal).toBe(0)
  })

  it('closing the replay goes back to a terminal that was in use', async () => {
    dock()
    act(() => { openTerminalDrawer() })
    openReplay()
    await screen.findByTestId('replay-player')
    fireEvent.click(screen.getByTestId('dock-replay-close'))
    expect(screen.queryByTestId('dock-tab-replay')).toBeNull()
    expect(terminal()!.hidden).toBe(false)
  })

  it('keeps a loaded replay in place while the dock is closed', async () => {
    dock()
    act(() => { openTerminalDrawer() })
    openReplay()
    await screen.findByTestId('replay-player')
    act(() => { closeTerminalDrawer() })
    expect(screen.getByTestId('bottom-dock').hidden).toBe(true)
    expect(terminal()).toBeNull()
    act(() => { openTerminalDrawer() })
    fireEvent.click(screen.getByTestId('dock-tab-replay'))
    expect(replay()!.hidden).toBe(false)
    expect(mounts.player).toBe(1)
  })

  it('Escape closes neither tab', async () => {
    dock()
    act(() => { openTerminalDrawer() })
    openReplay()
    await screen.findByTestId('replay-player')
    const tab = screen.getByTestId('dock-tab-replay')
    act(() => { tab.focus() })
    fireEvent.keyDown(tab, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(replay()).not.toBeNull()
    expect(_getShellState().drawerOpen).toBe(true)
  })

  it('moves between the tabs with the arrow keys', async () => {
    dock()
    act(() => { openTerminalDrawer() })
    openReplay()
    await screen.findByTestId('replay-player')
    const replayTab = screen.getByTestId('dock-tab-replay')
    act(() => { replayTab.focus() })
    fireEvent.keyDown(replayTab, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByTestId('dock-tab-terminal'))
    expect(_getShellState().dockTab).toBe('terminal')
    fireEvent.keyDown(screen.getByTestId('dock-tab-terminal'), { key: 'End' })
    expect(_getShellState().dockTab).toBe('replay')
  })

  it('read-only: the terminal is disabled in place and says why, and a replay still plays', async () => {
    setProjectReadOnly(true)
    dock()
    act(() => { openTerminalDrawer() })
    expect(screen.queryByTestId('bottom-dock')).toBeNull()
    openReplay()
    await screen.findByTestId('replay-player')
    const tab = screen.getByTestId('dock-tab-terminal')
    expect(tab.getAttribute('aria-disabled')).toBe('true')
    expect(tab.title).toBe(en['shell.readOnlyBlocked'])
    fireEvent.click(tab)
    expect(terminal()).toBeNull()
    expect(mounts.terminal).toBe(0)
    // Closing the dock would strand the replay with no way back to it.
    expect(screen.queryByTestId('terminal-drawer-close')).toBeNull()
    fireEvent.click(screen.getByTestId('dock-replay-close'))
    expect(screen.queryByTestId('bottom-dock')).toBeNull()
  })
})
