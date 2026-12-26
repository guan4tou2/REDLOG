import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { claimInspector, closeInspector, setInspectorSlot, useShell, type InspectorStep } from '../../lib/shellStore'
import { escapeBelongsAbove } from '../../lib/escapeLayer'
import { useI18n } from '../../i18n'
import { IconButton } from '../IconButton'

// The shared right-hand Inspector (docs/UIUX-STANDARD.md §28.3). The shell owns
// the column; a view owns what is in it. While nothing claims it the column is
// not drawn, so the view keeps 100% of the width; a claim slides it in beside
// the view without moving the view's scroll position.

/** Below this window width the Inspector slides over the view instead of
 *  taking a column from it: half a screen has no room for both. */
export const INSPECTOR_OVERLAY_BELOW_PX = 960

function useOverlay(): boolean {
  const narrow = (): boolean => typeof window !== 'undefined' && window.innerWidth < INSPECTOR_OVERLAY_BELOW_PX
  const [overlay, setOverlay] = useState(narrow)
  useEffect(() => {
    const onResize = (): void => setOverlay(narrow())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return overlay
}

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.classList?.contains('xterm-helper-textarea')
}

/** What a stepping key asks for, or null. ↑/k is the previous event of the
 *  list, ↓/j the next; a modifier makes it some other shortcut. */
export function stepKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): 'prev' | 'next' | null {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null
  if (e.key === 'ArrowUp' || e.key === 'k') return 'prev'
  if (e.key === 'ArrowDown' || e.key === 'j') return 'next'
  return null
}

/** The column, beside the view root. Its width is its content's: a claimant
 *  that can be resized keeps its own size and handle. The parent is
 *  `relative`, so the overlay form is placed against it. */
export function InspectorColumn(): JSX.Element {
  const { t } = useI18n()
  const claim = useShell((s) => s.inspector)
  const overlay = useOverlay()
  const slot = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    setInspectorSlot(slot.current)
    return () => setInspectorSlot(null)
  }, [])
  const step = claim?.step
  useEffect(() => {
    if (!claim) return
    const onKey = (e: KeyboardEvent): void => {
      // Escape closes the Inspector, unless a layer above it (a dialog, a
      // popover, the claimant's own handler) has already answered.
      if (e.key === 'Escape') {
        if (escapeBelongsAbove(e) || e.defaultPrevented) return
        e.preventDefault()
        // A focused field takes the first Escape (spec §12.3): it gives up
        // focus, and the next Escape closes the Inspector.
        if (typing(e.target)) { (e.target as HTMLElement).blur(); return }
        closeInspector()
        return
      }
      const s = claim.step
      if (!s || e.defaultPrevented || typing(e.target)) return
      const dir = stepKey(e)
      if (!dir) return
      e.preventDefault()
      // The ends stop: stepping does not wrap around the list.
      if (dir === 'prev' && s.index > 0) s.onStep(s.index - 1)
      if (dir === 'next' && s.index < s.total - 1) s.onStep(s.index + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [claim])
  return (
    <aside
      data-testid="inspector"
      data-owner={claim?.owner}
      aria-label={claim?.label}
      data-overlay={overlay ? 'true' : undefined}
      hidden={!claim}
      className={overlay
        ? 'absolute inset-y-0 right-0 z-30 flex max-w-[calc(100%-2rem)] min-h-0 flex-col border-l border-redlog-border bg-redlog-surface shadow-card'
        : 'flex h-full min-h-0 shrink-0 flex-col'}
    >
      {step && <InspectorStepBar step={step} onClose={closeInspector} t={t} />}
      <div ref={slot} data-testid="inspector-body" className="flex min-h-0 flex-1" />
    </aside>
  )
}

/** ‹ N/M › and close, for a claimant that reads one row of a list at a time. */
function InspectorStepBar({ step, onClose, t }: {
  step: InspectorStep
  onClose: () => void
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  const first = step.index <= 0
  const last = step.index >= step.total - 1
  return (
    <div data-testid="inspector-step" className="flex h-[34px] shrink-0 items-center gap-1 border-b border-redlog-border-subtle px-2">
      <IconButton label={t('shell.inspectorPrev')} aria-keyshortcuts="ArrowUp k" disabled={first} onClick={() => step.onStep(step.index - 1)} data-testid="inspector-prev">
        <ChevronLeft size={16} strokeWidth={1.5} aria-hidden />
      </IconButton>
      <span data-testid="inspector-position" className="min-w-[4rem] text-center font-mono text-xs tabular-nums text-redlog-text-dim">
        {t('shell.inspectorPosition', { index: step.index + 1, total: step.total })}
      </span>
      <IconButton label={t('shell.inspectorNext')} aria-keyshortcuts="ArrowDown j" disabled={last} onClick={() => step.onStep(step.index + 1)} data-testid="inspector-next">
        <ChevronRight size={16} strokeWidth={1.5} aria-hidden />
      </IconButton>
      <IconButton label={t('shell.inspectorClose')} aria-keyshortcuts="Escape" onClick={onClose} className="ml-auto" data-testid="inspector-close">
        <X size={16} strokeWidth={1.5} aria-hidden />
      </IconButton>
    </div>
  )
}

/** What a view renders to put `children` in the Inspector. It claims the
 *  panel while mounted; `onClose` is how the shell asks it to stop. A view
 *  that reads a list one row at a time passes `step`: the shell then draws
 *  ‹ N/M › and steps with ↑/↓ and k/j, and the view moves its own highlight. */
export function InspectorPortal({ owner, label, onClose, step, children }: {
  owner: string
  label: string
  onClose: () => void
  step?: InspectorStep
  children: ReactNode
}): JSX.Element | null {
  const slot = useShell((s) => s.inspectorSlot)
  const close = useRef(onClose)
  useLayoutEffect(() => { close.current = onClose })
  const stepRef = useRef(step)
  useLayoutEffect(() => { stepRef.current = step })
  const hasStep = !!step
  const index = step?.index ?? -1
  const total = step?.total ?? 0
  useLayoutEffect(() => claimInspector({
    owner, label, onClose: () => close.current(),
    step: hasStep ? { index, total, onStep: (i: number) => stepRef.current?.onStep(i) } : undefined
  }), [owner, label, hasStep, index, total])
  // No column on screen (a view rendered on its own, as in a test): the
  // content stays where its view put it rather than vanishing.
  return slot ? createPortal(children, slot) : <>{children}</>
}
