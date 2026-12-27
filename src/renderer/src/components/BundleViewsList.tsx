// C3.2(a) PR B2e: the finished bundle views, on the project picker, each
// opened read-only or deleted. Shown only outside a project (the picker, not
// the switcher), where nothing has to be left first; main refuses a delete in
// a view anyway. A view's row says only what RedLog's own view-complete.json
// says: the verdict reached at import, when, and how many rows. Every string
// is plain text.

import { useCallback, useEffect, useState } from 'react'
import { Button } from './Button'
import { confirm } from './ConfirmDialog'
import { ReexportDialog } from './ReexportDialog'
import { useI18n } from '../i18n'
import { formatDateTime } from '../lib/time'
import type { ListedView } from '../../../core/bundle-import/views'

type OpenedProject = { id: string; name: string; readOnly: true }

type ListState = { at: 'loading' } | { at: 'failed' } | { at: 'ready'; views: ListedView[] }
/** What the last action on one row left to say. */
type RowNote = { id: string; kind: 'open-refused'; error: string; problems: string[] } | { id: string; kind: 'open-failed' | 'delete-failed' }

const VERDICTS = Object.freeze(['verified', 'notAuthenticated', 'keyChangeUnendorsed'])

export function BundleViewsList({ disabled, onOpened }: { disabled: boolean; onOpened: (project: OpenedProject) => void }): JSX.Element {
  const { t } = useI18n()
  const [list, setList] = useState<ListState>({ at: 'loading' })
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<RowNote | null>(null)
  const [reexportId, setReexportId] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setList({ at: 'loading' })
    try {
      const views = await window.redlog.bundleView.list()
      setList(Array.isArray(views) ? { at: 'ready', views } : { at: 'failed' })
    } catch { setList({ at: 'failed' }) }
  }, [])
  useEffect(() => { void load() }, [load])

  const open = async (id: string): Promise<void> => {
    setBusy(id)
    setNote(null)
    try {
      const opened = await window.redlog.bundleView.open(id)
      if (!opened.ok) { setNote({ id, kind: 'open-refused', error: opened.error, problems: opened.problems ?? [] }); return }
      const project = await window.redlog.project.active().catch(() => null)
      if (!project) { setNote({ id, kind: 'open-failed' }); return }
      onOpened({ id: project.id, name: project.name, readOnly: true })
    } catch {
      setNote({ id, kind: 'open-failed' })
    } finally { setBusy(null) }
  }

  /** The view named by when it was imported, the one fact a row shows
   *  that tells two views apart. */
  const imported = (v: ListedView): string => v.summary && v.summary.completedAt > 0
    ? t('bundleView.list.importedAt', { when: formatDateTime(v.summary.completedAt) }) : t('bundleView.list.importedUnknown')

  const remove = async (v: ListedView): Promise<void> => {
    const id = v.id
    setNote(null)
    if (!await confirm(t('bundleView.list.deleteTitle'), t('bundleView.list.deleteMessage', { view: imported(v) }), true)) return
    setBusy(id)
    let failed = false
    try {
      const done = await window.redlog.bundleView.delete(id)
      failed = !done.ok
    } catch { failed = true }
    // Listed again either way: a failed delete may still have moved the folder.
    await load()
    if (failed) setNote({ id, kind: 'delete-failed' })
    setBusy(null)
  }

  const verdict = (v: ListedView): string => {
    const c = v.summary?.category
    return t(`bundleView.list.verdict.${c && VERDICTS.includes(c) ? c : 'unknown'}`)
  }

  return (
    <section data-testid="bundle-views" aria-labelledby="bundle-views-heading" className="mt-3 border-t border-redlog-border-subtle pt-3 text-xs">
      <h3 id="bundle-views-heading" className="mb-2 text-sm text-redlog-text">{t('bundleView.list.title')}</h3>
      {list.at === 'loading' && (
        <div data-testid="bundle-views-status" data-state="loading" role="status" aria-label={t('bundleView.list.loading')} className="space-y-1">
          {[0, 1].map((row) => <div key={row} className="h-9 rounded bg-redlog-elevated" />)}
        </div>
      )}
      {list.at === 'failed' && (
        <div data-testid="bundle-views-status" data-state="failed" role="alert" className="flex flex-wrap items-center gap-2">
          <p className="text-redlog-danger">{t('bundleView.list.failed')}</p>
          <Button size="compact" level="quiet" onClick={() => void load()}>{t('common.retry')}</Button>
        </div>
      )}
      {list.at === 'ready' && list.views.length === 0 && (
        <p data-testid="bundle-views-status" data-state="empty" className="text-redlog-text-dim">{t('bundleView.list.empty')}</p>
      )}
      {list.at === 'ready' && list.views.length > 0 && (
        <ul data-testid="bundle-views-list" className="space-y-1">
          {list.views.map((v) => (
            <li key={v.id} data-testid="bundle-view-row" data-view-id={v.id} className="rounded border border-redlog-border-subtle px-2 py-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1">
                  <p className={v.summary?.category === 'verified' ? 'text-redlog-text' : 'text-redlog-warn'}>{verdict(v)}</p>
                  <p className="text-redlog-text-dim">
                    {imported(v)}
                    {v.summary && <span className="ml-3">{t('bundleView.list.rows', { count: v.summary.rows })}</span>}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button size="compact" data-testid="bundle-view-open" disabled={disabled || busy !== null} onClick={() => void open(v.id)}>{t('bundleView.list.open')}</Button>
                  <Button size="compact" level="quiet" data-testid="bundle-view-reexport" disabled={disabled || busy !== null} onClick={() => setReexportId(v.id)}>{t('bundleView.reexport.open')}</Button>
                  <Button size="compact" level="quiet" data-testid="bundle-view-delete" disabled={disabled || busy !== null} onClick={() => void remove(v)}>{t('bundleView.list.delete')}</Button>
                </div>
              </div>
              {note?.id === v.id && (
                <div role="alert" data-testid="bundle-view-row-error" data-kind={note.kind} className="mt-1 space-y-0.5">
                  <p className="text-redlog-danger">
                    {note.kind === 'open-refused' ? t(`bundleView.openRefused.${note.error}`) : note.kind === 'open-failed' ? t('bundleView.openRefused.open-failed') : t('bundleView.list.deleteFailed')}
                  </p>
                  {note.kind === 'open-refused' && note.problems.length > 0 && (
                    <ul className="space-y-0.5 font-mono text-redlog-text [overflow-wrap:anywhere]">
                      {note.problems.map((p, i) => <li key={i}>{p}</li>)}
                    </ul>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <ReexportDialog viewId={reexportId} onClose={() => setReexportId(null)} />
    </section>
  )
}
