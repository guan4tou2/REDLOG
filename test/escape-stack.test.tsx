// @vitest-environment jsdom
//
// UI v2 spec §12.3: each Escape closes exactly one thing, the top one, in the
// order menu, dialog, recording popover, text field, selection, Inspector.
// With focus in the terminal, Escape is the terminal's.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { I18nProvider } from '../src/renderer/src/i18n'
import { registerEscapeLayer, useEscapeLayer, type EscapeStep } from '../src/renderer/src/lib/escapeStack'
import { escapeBelongsAbove } from '../src/renderer/src/lib/escapeLayer'
import { InspectorColumn, InspectorPortal } from '../src/renderer/src/components/shell/Inspector'
import { MoreMenu } from '../src/renderer/src/components/shell/MoreMenu'
import { Modal } from '../src/renderer/src/components/Modal'
import { SearchInput } from '../src/renderer/src/components/SearchInput'

const offs: Array<() => void> = []
afterEach(() => {
  while (offs.length) offs.pop()!()
  cleanup()
  document.body.innerHTML = ''
})

/** A layer that takes itself off the stack when it closes. */
function layer(step: Exclude<EscapeStep, 4>, log: string[], name: string): void {
  const off = registerEscapeLayer(step, () => { log.push(name); off() })
  offs.push(off)
}
const esc = (at: EventTarget = document.activeElement ?? window, init: KeyboardEventInit = {}): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init })
  act(() => { at.dispatchEvent(e) })
  return e
}
function field(attrs: Record<string, string> = {}): HTMLInputElement {
  const input = document.createElement('input')
  for (const [k, v] of Object.entries(attrs)) input.setAttribute(k, v)
  document.body.appendChild(input)
  return input
}

describe('the Escape stack', () => {
  it('closes one layer per press, in the spec order, whatever order they opened in', () => {
    const log: string[] = []
    // Opened bottom-first and top-last would hide a "last opened wins" bug,
    // so open them scrambled.
    layer(6, log, 'inspector')
    layer(2, log, 'dialog')
    layer(5, log, 'selection')
    layer(1, log, 'menu')
    layer(3, log, 'popover')
    const input = field()
    input.value = 'typed'
    input.focus()
    esc(); expect(log).toEqual(['menu'])
    esc(); expect(log).toEqual(['menu', 'dialog'])
    esc(); expect(log).toEqual(['menu', 'dialog', 'popover'])
    // Step 4: a field without data-escape-clears only gives up focus.
    expect(document.activeElement).toBe(input)
    esc(input); expect(document.activeElement).not.toBe(input)
    expect(log).toEqual(['menu', 'dialog', 'popover'])
    esc(); expect(log).toEqual(['menu', 'dialog', 'popover', 'selection'])
    esc(); expect(log).toEqual(['menu', 'dialog', 'popover', 'selection', 'inspector'])
    // Nothing left: the Escape is not taken.
    expect(esc().defaultPrevented).toBe(false)
  })

  it('keeps the value of a field that has not opted in to clearing', () => {
    const input = field()
    input.value = 'keep me'
    input.focus()
    const e = esc(input)
    expect(e.defaultPrevented).toBe(true)
    expect(input.value).toBe('keep me')
    expect(document.activeElement).not.toBe(input)
  })

  it('clears a search field first, then takes focus out of it, then reaches the Inspector', () => {
    const log: string[] = []
    layer(6, log, 'inspector')
    const onChange = vi.fn()
    function Search(): JSX.Element {
      const [q, setQ] = useState('needle')
      return <SearchInput data-testid="q" label="Search" value={q} onChange={(v) => { onChange(v); setQ(v) }} />
    }
    render(<Search />)
    const input = screen.getByTestId('q') as HTMLInputElement
    input.focus()
    esc(input)
    expect(onChange).toHaveBeenCalledWith('')
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
    esc(input)
    expect(document.activeElement).not.toBe(input)
    expect(log).toEqual([])
    esc()
    expect(log).toEqual(['inspector'])
  })

  it('closes the dialog opened last first', () => {
    const log: string[] = []
    layer(2, log, 'settings')
    layer(2, log, 'confirm')
    esc(); esc()
    expect(log).toEqual(['confirm', 'settings'])
  })

  it('closes nothing while the terminal has focus', () => {
    const log: string[] = []
    layer(1, log, 'shell menu')
    layer(6, log, 'inspector')
    const term = document.createElement('div')
    term.className = 'xterm'
    const textarea = document.createElement('textarea')
    term.appendChild(textarea)
    document.body.appendChild(term)
    textarea.focus()
    const e = esc(textarea)
    expect(log).toEqual([])
    expect(e.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(textarea)
  })

  it('ignores an Escape that an input method is composing', () => {
    const log: string[] = []
    layer(2, log, 'dialog')
    esc(window, { isComposing: true })
    esc(window, { keyCode: 229 })
    expect(log).toEqual([])
    esc()
    expect(log).toEqual(['dialog'])
  })

  it('leaves the lower steps an Escape something already answered, but not the upper ones', () => {
    const log: string[] = []
    layer(6, log, 'inspector')
    const row = document.createElement('div')
    row.tabIndex = 0
    row.addEventListener('keydown', (e) => e.preventDefault())
    document.body.appendChild(row)
    row.focus()
    esc(row)
    expect(log).toEqual([])
    // A menu listens in the capture phase: it answers before the row does.
    layer(1, log, 'menu')
    esc(row)
    expect(log).toEqual(['menu'])
  })

  it('keeps the deprecated escapeBelongsAbove answering for the surfaces that still use it', () => {
    const plain = (): KeyboardEvent => new KeyboardEvent('keydown', { key: 'Escape' })
    expect(escapeBelongsAbove(plain())).toBe(false)
    const off = registerEscapeLayer(6, () => {})
    expect(escapeBelongsAbove(plain())).toBe(false)
    off()
    const offSelection = registerEscapeLayer(5, () => {})
    expect(escapeBelongsAbove(plain())).toBe(true)
    offSelection()
    expect(escapeBelongsAbove(plain())).toBe(false)
  })
})

function Claimant(): JSX.Element {
  const [open, setOpen] = useState(true)
  return open
    ? <InspectorPortal owner="test" label="Details" onClose={() => setOpen(false)}><p data-testid="claim-body">row</p></InspectorPortal>
    : <></>
}

/** A context menu drawn in a portal on the body, as a row menu is. */
function PortalMenu(): JSX.Element {
  const [open, setOpen] = useState(true)
  useEscapeLayer(1, open, () => setOpen(false))
  return open
    ? createPortal(<div role="menu" data-testid="portal-menu"><button type="button" role="menuitem" data-testid="portal-item">Copy</button></div>, document.body)
    : <></>
}

describe('the Escape stack with the real layers', () => {
  it('Escape inside a portaled menu over the Inspector closes only the menu', () => {
    render(<I18nProvider><InspectorColumn /><Claimant /><PortalMenu /></I18nProvider>)
    const item = screen.getByTestId('portal-item')
    act(() => { item.focus() })
    esc(item)
    expect(screen.queryByTestId('portal-menu')).toBeNull()
    expect(screen.getByTestId('claim-body')).not.toBeNull()
    esc()
    expect(screen.queryByTestId('claim-body')).toBeNull()
  })

  it('the More menu, a dialog, a search field and the Inspector, one per press', () => {
    function Page(): JSX.Element {
      const [dialog, setDialog] = useState(true)
      const [q, setQ] = useState('x')
      return <>
        <InspectorColumn />
        <Claimant />
        <MoreMenu readOnly={false} />
        <SearchInput data-testid="q" label="Search" value={q} onChange={setQ} />
        <Modal open={dialog} onClose={() => setDialog(false)} label="Settings"><button type="button" data-testid="in-dialog">OK</button></Modal>
      </>
    }
    render(<I18nProvider><Page /></I18nProvider>)
    fireEvent.click(screen.getByTestId('titlebar-more'))
    const menu = screen.getByTestId('titlebar-more-menu')
    act(() => { (menu.querySelector('[role="menuitem"]') as HTMLElement).focus() })
    // The menu opened over the dialog: the menu goes first.
    esc()
    expect(screen.queryByTestId('titlebar-more-menu')).toBeNull()
    expect(screen.getByTestId('in-dialog')).not.toBeNull()
    esc()
    expect(screen.queryByTestId('in-dialog')).toBeNull()
    const input = screen.getByTestId('q') as HTMLInputElement
    act(() => { input.focus() })
    esc(input)
    expect(input.value).toBe('')
    esc(input)
    expect(document.activeElement).not.toBe(input)
    expect(screen.getByTestId('claim-body')).not.toBeNull()
    esc()
    expect(screen.queryByTestId('claim-body')).toBeNull()
  })
})
