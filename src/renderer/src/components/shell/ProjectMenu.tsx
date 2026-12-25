import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useI18n } from '../../i18n'
import { Button, FIELD_FOCUS_RING } from '../Button'

// The project name on the top bar opens this menu; it does not close the
// project (UI-V2-REDESIGN-SPEC §10.3, audit P0-7). It says whether the project
// is recording. Switching opens the project picker over the open project
// (shell/ProjectSwitcher.tsx), and both it and closing keep the original
// confirmation:
// capture stops, the terminals and browser that close are listed, pending
// settings are saved first, and a failed save does not leave.

export function ProjectMenu({ name, recording, readOnly, onSwitch, onClose }: {
  name: string
  recording: boolean | null
  readOnly: boolean
  onSwitch: () => void
  onClose: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    first.current?.focus()
    const onDown = (e: MouseEvent): void => { if (!wrap.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const state = readOnly ? t('statusBar.readOnly') : recording === null ? t('overlay.recUnknown') : recording ? t('shell.recording') : t('statusBar.paused')
  const run = (fn: () => void): void => { setOpen(false); fn() }
  return (
    <div ref={wrap} className="relative flex min-w-0" onKeyDown={(e) => {
      if (e.key !== 'Escape' || !open) return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      button.current?.focus()
    }}>
      <button
        ref={button}
        type="button"
        data-testid="titlebar-leave-project"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-7 min-w-[3rem] max-w-[16rem] items-center gap-1 rounded border border-redlog-border px-2 text-sm text-redlog-text hover:bg-redlog-elevated ${FIELD_FOCUS_RING}`}
      >
        <span className="min-w-0 truncate" title={name}>{name}</span>
        <ChevronDown size={16} strokeWidth={1.5} aria-hidden className="shrink-0 text-redlog-text-dim" />
      </button>
      {open && (
        <div role="menu" data-testid="project-menu" className="absolute left-0 top-full z-40 mt-1 flex w-64 flex-col rounded border border-redlog-border bg-redlog-surface shadow-card">
          <div className="flex h-9 items-center gap-2 border-b border-redlog-border-subtle px-3">
            <span className="min-w-0 flex-1 truncate text-sm text-redlog-text" title={name}>{name}</span>
            <span data-testid="project-menu-state" className={`shrink-0 text-xs ${recording === false && !readOnly ? 'text-redlog-warn' : 'text-redlog-text-dim'}`}>{state}</span>
          </div>
          <div className="flex flex-col gap-1 p-1">
            <Button ref={first} role="menuitem" level="quiet" size="compact" className="justify-start" data-testid="project-menu-switch" onClick={() => run(onSwitch)}>{t('shell.switchProject')}</Button>
            <Button role="menuitem" level="quiet" size="compact" className="justify-start" data-testid="project-menu-close" onClick={() => run(onClose)}>{t('app.closeProject')}</Button>
          </div>
        </div>
      )}
    </div>
  )
}
