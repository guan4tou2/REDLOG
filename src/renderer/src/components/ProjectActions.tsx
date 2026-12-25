import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { FIELD_FOCUS_RING } from './Button'

type Props = {
  trigger: HTMLButtonElement
  onClose: () => void
  onRename: () => void
  /** Spec 073 FR-031: archive, or unarchive when `archived`. */
  archived: boolean
  onArchive: () => void
  /** Spec 073 FR-038. */
  onBackup: () => void
  /** Spec 073 FR-039a. */
  onRecover: () => void
  onDelete: () => void
}

// Outside the virtual scroller so the last row's menu cannot be clipped.
export function ProjectActions({ trigger, onClose, onRename, archived, onArchive, onBackup, onRecover, onDelete }: Props): JSX.Element {
  const { t } = useI18n()
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = menu.current!
    const anchor = trigger.getBoundingClientRect()
    const box = panel.getBoundingClientRect()
    const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1
    const below = anchor.bottom + 4
    const top = below + box.height <= innerHeight - 8 ? below : anchor.top - box.height - 4
    panel.style.top = Math.max(8, top) / zoom + 'px'
    panel.style.left = Math.max(8, Math.min(innerWidth - box.width - 8, anchor.right - box.width)) / zoom + 'px'
    panel.querySelector('button')?.focus({ preventScroll: true })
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
  }, [trigger, onClose])

  function close(): void {
    trigger.focus({ preventScroll: true })
    onClose()
  }
  const item = `flex w-full items-center justify-between gap-6 rounded px-3 py-2 text-xs hover:bg-redlog-elevated focus-visible:bg-redlog-elevated pointer-coarse:min-h-[calc(44px/var(--app-zoom,0.9))] ${FIELD_FOCUS_RING}`
  return createPortal(
    <div ref={menu} role="menu" aria-label={trigger.getAttribute('aria-label') ?? undefined}
      className="fixed z-40 min-w-40 rounded-lg border border-redlog-border bg-redlog-surface p-1.5 text-redlog-text shadow-xl"
      onKeyDown={e => {
        if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return }
        if (e.key === 'Tab') { close(); return }
        if (!['Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') { close(); return }
        const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const last = buttons.length - 1
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? last
          : e.key === 'ArrowDown' ? (at >= last ? 0 : at + 1) : (at <= 0 ? last : at - 1)
        buttons[next].focus()
      }}>
      <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => { close(); onRename() }}>
        {t('project.rename')}<kbd aria-hidden className="text-redlog-text-faint">F2</kbd>
      </button>
      <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => { close(); onArchive() }}>
        {t(archived ? 'project.unarchive' : 'project.archive')}
      </button>
      <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => { close(); onBackup() }}>
        {t('project.backup')}
      </button>
      <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => { close(); onRecover() }}>
        {t('project.recover')}
      </button>
      <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => { close(); onDelete() }}>
        {t('project.delete')}
      </button>
    </div>, document.body
  )
}
