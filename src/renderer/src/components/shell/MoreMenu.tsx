import { useEffect, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { useI18n } from '../../i18n'
import { Button } from '../Button'
import { IconButton } from '../IconButton'
import { openTerminalDrawer } from '../../lib/shellStore'

// Narrow, mark and the terminal fold into one "More" menu on the main row
// (UI-V2-REDESIGN-SPEC §8.5). The IP and recording status never fold. In an
// archived project both items stay in place, disabled, with the reason
// (§10.2).

export function MoreMenu({ readOnly }: { readOnly: boolean }): JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    first.current?.focus()
    const onDown = (e: MouseEvent): void => { if (!wrap.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const blocked = readOnly ? t('shell.readOnlyBlocked') : undefined
  const run = (fn: () => void): void => { setOpen(false); fn() }
  return (
    <div ref={wrap} className="relative" onKeyDown={(e) => {
      if (e.key !== 'Escape' || !open) return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      wrap.current?.querySelector<HTMLButtonElement>('[data-testid="titlebar-more"]')?.focus()
    }}>
      <IconButton label={t('shell.more')} data-testid="titlebar-more" aria-haspopup="menu" aria-expanded={open}
        className="h-7 w-7 border border-redlog-border text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text"
        onClick={() => setOpen((v) => !v)}>
        <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden />
      </IconButton>
      {open && (
        <div role="menu" data-testid="titlebar-more-menu" className="absolute right-0 top-full z-40 mt-1 flex w-44 flex-col gap-1 rounded border border-redlog-border bg-redlog-surface p-1 shadow-card">
          <Button ref={first} role="menuitem" level="quiet" size="compact" className="justify-start" disabled={readOnly} title={blocked}
            data-testid="titlebar-more-mark" onClick={() => run(() => window.dispatchEvent(new Event('redlog:open-marker')))}>{t('shell.mark')}</Button>
          <Button role="menuitem" level="quiet" size="compact" className="justify-start" disabled={readOnly} title={blocked}
            data-testid="titlebar-more-terminal" onClick={() => run(openTerminalDrawer)}>{t('sidebar.terminal')}</Button>
        </div>
      )}
    </div>
  )
}
