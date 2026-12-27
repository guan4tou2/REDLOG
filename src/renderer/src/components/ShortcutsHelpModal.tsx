import { X } from '@phosphor-icons/react'
import { appShortcuts, type ShortcutGroup } from '../lib/shortcuts'
import { DEFAULT_ORDER, NUMBERED_SLOTS } from '../lib/sidebarOrder'
import { IconButton } from './IconButton'
import { SectionLabel } from './SectionLabel'
import { Modal } from './Modal'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** The keys of the app, wherever `?` is pressed: this page's own first, then
 *  the ones that work everywhere. Both lists come from lib/shortcuts.ts, the
 *  table the handlers dispatch on, so what is shown is what is bound. */
export function globalShortcutGroup(isMac: boolean): ShortcutGroup {
  return {
    label: 'shortcuts.group.everywhere',
    rows: appShortcuts(DEFAULT_ORDER.slice(0, NUMBERED_SLOTS), isMac)
      .filter((r) => r.scope !== 'terminal')
      .map((r) => ({ keys: r.keys, label: r.label }))
  }
}

/** The page's own keys, for the pages that have any besides the Timeline
 *  (which passes its own). */
export function pageShortcutGroups(view: string, isMac: boolean): ShortcutGroup[] {
  if (view !== 'terminal') return []
  return [{
    label: 'shortcuts.group.terminal',
    rows: appShortcuts(DEFAULT_ORDER.slice(0, NUMBERED_SLOTS), isMac).filter((r) => r.scope === 'terminal').map((r) => ({ keys: r.keys, label: r.label }))
  }]
}

export function ShortcutsHelpModal({ open, onClose, isMac, t, page, testId = 'shortcuts-help' }: {
  open: boolean
  onClose: () => void
  isMac: boolean
  t: Translate
  /** This page's groups; empty when the page has no keys of its own. */
  page: ShortcutGroup[]
  testId?: string
}): JSX.Element | null {
  if (!open) return null
  const groups = [...page, globalShortcutGroup(isMac)]
  return (
    <Modal
      open={open}
      onClose={onClose}
      label={t('timeline.help.title')}
      testId={testId}
      backdropClassName="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-24"
    >
      <div className="w-[560px] max-w-[92vw] rounded-xl border border-redlog-border bg-redlog-surface shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-redlog-border">
          <h2 className="text-xs font-semibold text-redlog-text">{t('timeline.help.title')}</h2>
          <IconButton label={t('timeline.help.close')} data-testid={`${testId}-close`} onClick={onClose}
            className="ml-auto p-1 text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text">
            <X size={16} aria-hidden />
          </IconButton>
        </div>
        <div className="px-4 py-3 space-y-3 max-h-[70vh] overflow-y-auto">
          {groups.map((group) => (
            <div key={group.label} data-testid="shortcuts-group">
              <SectionLabel className="mb-1">{t(group.label)}</SectionLabel>
              <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                {group.rows.map((row) => (
                  <div key={`${row.keys}:${row.label}`} className="contents">
                    <kbd className="font-mono text-xs text-redlog-text bg-redlog-elevated border border-redlog-border rounded px-1.5 py-0.5 whitespace-nowrap">{row.keys}</kbd>
                    <span className="text-redlog-text-dim">{t(row.label)}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="px-3 py-1.5 border-t border-redlog-border text-xs text-redlog-text-dim text-center">
          {t('timeline.help.footer')}
        </div>
      </div>
    </Modal>
  )
}
