// @vitest-environment jsdom
//
// t16j polish: `?` lists the keys on every page, this page's first, then the
// ones that work everywhere, from the table the handlers dispatch on.

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import { ShortcutsHelpModal, pageShortcutGroups, globalShortcutGroup } from '../src/renderer/src/components/ShortcutsHelpModal'
import { TimelineHelpModal } from '../src/renderer/src/components/TimelineHelpModal'
import { appShortcuts, timelineShortcuts } from '../src/renderer/src/lib/shortcuts'
import { DEFAULT_ORDER, NUMBERED_SLOTS } from '../src/renderer/src/lib/sidebarOrder'

afterEach(cleanup)

function Host({ view, onClose = () => {} }: { view: string; onClose?: () => void }): JSX.Element {
  const { t } = useI18n()
  return <ShortcutsHelpModal open onClose={onClose} isMac t={t} page={pageShortcutGroups(view, true)} />
}

describe('the shortcuts panel', () => {
  it('lists every app key that is not the Terminal\'s, `?` included', () => {
    const rows = globalShortcutGroup(true).rows.map((r) => r.keys)
    const want = appShortcuts(DEFAULT_ORDER.slice(0, NUMBERED_SLOTS), true).filter((r) => r.scope !== 'terminal').map((r) => r.keys)
    expect(rows).toEqual(want)
    expect(rows).toContain('?')
  })

  it('puts the Terminal\'s keys first on the Terminal, and nothing extra elsewhere', () => {
    render(<I18nProvider><Host view="terminal" /></I18nProvider>)
    const groups = screen.getAllByTestId('shortcuts-group')
    expect(groups).toHaveLength(2)
    expect(groups[0].textContent).toMatch(/⌘T/)
    cleanup()
    render(<I18nProvider><Host view="evidence" /></I18nProvider>)
    expect(screen.getAllByTestId('shortcuts-group')).toHaveLength(1)
  })

  it('closes from a labelled icon button', () => {
    let closed = 0
    render(<I18nProvider><Host view="dashboard" onClose={() => { closed++ }} /></I18nProvider>)
    const close = screen.getByTestId('shortcuts-help-close')
    expect(close.tagName).toBe('BUTTON')
    expect(close.getAttribute('aria-label')).toBeTruthy()
    expect(close.querySelector('svg')).toBeTruthy()
    expect(close.textContent).not.toContain('×')
    fireEvent.click(close)
    expect(closed).toBe(1)
  })

  it('on the Timeline, shows the Timeline\'s groups and then the app\'s', () => {
    function T(): JSX.Element { const { t } = useI18n(); return <TimelineHelpModal open onClose={() => {}} isMac t={t} /> }
    render(<I18nProvider><T /></I18nProvider>)
    expect(screen.getAllByTestId('shortcuts-group')).toHaveLength(timelineShortcuts(true).length + 1)
    expect(screen.getByTestId('timeline-help-close')).toBeTruthy()
  })
})

describe('the `?` key', () => {
  const press = (target: EventTarget, key: string): void => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) }

  it('opens the panel on a page, and leaves the Timeline to answer it itself', async () => {
    const { renderHook } = await import('@testing-library/react')
    const { useAppShortcuts } = await import('../src/renderer/src/hooks/useAppShortcuts')
    const toggle = { calls: 0 }
    const on = (view: 'evidence' | 'timeline') => renderHook(() => useAppShortcuts({ id: 'p', name: 'P' }, view, () => {}, () => {}, (k) => k, () => {}, () => { toggle.calls++ }))
    const a = on('evidence'); press(document.body, '?'); a.unmount()
    expect(toggle.calls).toBe(1)
    const b = on('timeline'); press(document.body, '?'); b.unmount()
    expect(toggle.calls).toBe(1)
  })

  it('is a character, not a shortcut, in a text field and in the terminal', async () => {
    const { renderHook } = await import('@testing-library/react')
    const { useAppShortcuts } = await import('../src/renderer/src/hooks/useAppShortcuts')
    let calls = 0
    const h = renderHook(() => useAppShortcuts({ id: 'p', name: 'P' }, 'terminal', () => {}, () => {}, (k) => k, () => {}, () => { calls++ }))
    for (const cls of ['', 'xterm-helper-textarea']) {
      const field = document.createElement('textarea'); field.className = cls; document.body.appendChild(field)
      press(field, '?'); field.remove()
    }
    h.unmount()
    expect(calls).toBe(0)
  })
})
