import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FIELD_FOCUS_RING } from './Button'
import { useEscapeLayer } from '../lib/escapeStack'

export const MENU_ITEM = `flex w-full items-center justify-between gap-6 rounded px-3 py-2 text-xs hover:bg-redlog-elevated focus-visible:bg-redlog-elevated pointer-coarse:min-h-[calc(44px/var(--app-zoom,0.9))] ${FIELD_FOCUS_RING}`

/** A menu under the button that opened it, drawn outside every scroll box so a
 *  row that scrolls or virtualizes cannot clip it. The chosen item takes the
 *  focus, else the first. `align` is the edge it shares with the button. */
export function AnchoredMenu({ trigger, onClose, align = 'end', testId, children }: {
  trigger: HTMLButtonElement
  onClose: () => void
  align?: 'start' | 'end'
  testId?: string
  /** `run` closes the menu, gives the focus back, then acts. */
  children: (run: (act: () => void) => void) => ReactNode
}): JSX.Element {
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = menu.current!
    const anchor = trigger.getBoundingClientRect()
    const box = panel.getBoundingClientRect()
    const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1
    const below = anchor.bottom + 4
    const top = below + box.height <= innerHeight - 8 ? below : anchor.top - box.height - 4
    const left = align === 'end' ? anchor.right - box.width : anchor.left
    panel.style.top = Math.max(8, top) / zoom + 'px'
    panel.style.left = Math.max(8, Math.min(innerWidth - box.width - 8, left)) / zoom + 'px'
    ;(panel.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel.querySelector('button'))?.focus({ preventScroll: true })
    const outside = (e: Event): void => {
      const node = e.target as Node
      if (!panel.contains(node) && !trigger.contains(node)) onClose()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', onClose)
      // Resize and scroll can remove the menu while it still owns focus.
      // A click into another control retains its native focus behaviour.
      if (panel.contains(document.activeElement)) trigger.focus({ preventScroll: true })
    }
  }, [trigger, onClose, align])

  function close(): void {
    trigger.focus({ preventScroll: true })
    onClose()
  }
  useEscapeLayer(1, true, close)
  return createPortal(
    <div ref={menu} role="menu" data-testid={testId} aria-label={trigger.getAttribute('aria-label') ?? undefined}
      className="fixed z-40 min-w-40 rounded-lg border border-redlog-border bg-redlog-surface p-1.5 text-redlog-text shadow-xl"
      onKeyDown={e => {
        if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return }
        if (e.key === 'Tab') { close(); return }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const last = buttons.length - 1
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? last
          : e.key === 'ArrowDown' ? (at >= last ? 0 : at + 1) : (at <= 0 ? last : at - 1)
        buttons[next].focus()
      }}>
      {children((act) => { close(); act() })}
    </div>, document.body
  )
}
