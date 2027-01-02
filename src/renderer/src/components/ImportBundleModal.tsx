// C3.2(a) PR B2c: import someone else's bundle, a folder or one `.redlog`
// file, and open it read-only
// (#315 "What the operator gets"). Before anything starts the dialog says
// recording stops, and which open project closes. The bundle is picked in a
// native dialog in main; the renderer never sends a path. A refusal names its
// stage and what the rule found; anything else is said without detail.
//
// Every string from the bundle (a refusal's detail, an open refusal's problem
// lines) arrives through main's bundleText and is shown as plain text.

import { useEffect, useRef, useState } from 'react'
import { X } from '@phosphor-icons/react'
import { Modal } from './Modal'
import { Button } from './Button'
import { IconButton } from './IconButton'
import { useI18n } from '../i18n'
import type { BundleImportResult } from '../../../main/ipc/bundle-view'
import type { ViewOpenResult } from '../../../main/services/bundle-view-session'
import type { ImportProgress } from '../../../core/bundle-import/import'
import type { ImportStage } from '../../../core/bundle-import/refusal'

type OpenedProject = { id: string; name: string; readOnly?: boolean }

type Phase =
  | { at: 'ready' }
  | { at: 'importing'; stage: ImportProgress | null }
  | { at: 'opening' }
  | { at: 'refused'; stage: ImportStage; reason: string; detail: string }
  | { at: 'cancelled' }
  | { at: 'failed' }
  | { at: 'open-refused'; error: Exclude<ViewOpenResult, { ok: true }>['error']; problems: string[] }

export function ImportBundleModal({ open, onClose, onOpened }: {
  open: boolean
  onClose: () => void
  onOpened: (project: OpenedProject) => void
}): JSX.Element | null {
  const { t } = useI18n()
  const [phase, setPhase] = useState<Phase>({ at: 'ready' })
  const [live, setLive] = useState<string | null>(null)
  const pickRef = useRef<HTMLButtonElement | null>(null)
  const busy = phase.at === 'importing' || phase.at === 'opening'

  useEffect(() => {
    if (!open) return
    setPhase({ at: 'ready' })
    let alive = true
    window.redlog.project.active()
      .then((p) => { if (alive) setLive(p && !p.readOnly ? p.name : null) })
      .catch(() => { if (alive) setLive(null) })
    return () => { alive = false }
  }, [open])

  useEffect(() => {
    if (!open) return
    return window.redlog.bundleView.onProgress(({ stage }) => setPhase((p) => (p.at === 'importing' ? { at: 'importing', stage } : p)))
  }, [open])

  const start = async (from: 'folder' | 'file'): Promise<void> => {
    if (busy) return
    setPhase({ at: 'importing', stage: null })
    let result: BundleImportResult
    try { result = await window.redlog.bundleView.pickAndImport(from) } catch { setPhase({ at: 'failed' }); return }
    if (!result.ok) {
      if (result.error === 'not-picked') setPhase({ at: 'ready' })
      else if (result.error === 'cancelled') setPhase({ at: 'cancelled' })
      else if (result.error === 'refused') setPhase({ at: 'refused', stage: result.stage, reason: result.reason, detail: result.detail })
      else setPhase({ at: 'failed' })
      return
    }
    setPhase({ at: 'opening' })
    let opened: ViewOpenResult
    try { opened = await window.redlog.bundleView.open(result.id) } catch { setPhase({ at: 'failed' }); return }
    if (!opened.ok) { setPhase({ at: 'open-refused', error: opened.error, problems: opened.problems ?? [] }); return }
    const project = await window.redlog.project.active().catch(() => null)
    if (!project) { setPhase({ at: 'failed' }); return }
    onOpened({ id: project.id, name: project.name, readOnly: true })
  }

  const cancel = (): void => { void window.redlog.bundleView.cancel().catch(() => {}) }
  const close = (): void => { if (!busy) onClose() }

  return (
    <Modal open={open} onClose={close} label={t('bundleView.importTitle')} initialFocus={pickRef} dismissOnBackdrop={!busy} testId="import-bundle"
      panelClassName="w-full max-w-xl m-4 flex max-h-[calc(92vh/var(--app-zoom,0.9))] flex-col rounded-xl border border-redlog-border-subtle bg-redlog-surface shadow-2xl">
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-redlog-border-subtle px-6 py-4">
        <h2 className="text-sm font-semibold text-redlog-text">{t('bundleView.importTitle')}</h2>
        <IconButton label={t('common.close')} data-testid="import-bundle-close" disabled={busy} onClick={close}
          className="p-1 text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text">
          <X size={16} aria-hidden />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-5 text-xs">
        <p data-testid="import-bundle-notice" className="text-redlog-text">
          {t('bundleView.recordingStops')}{live && <> {t('bundleView.liveCloses', { name: live })}</>}
        </p>
        {phase.at === 'importing' && (
          <p role="status" data-testid="import-bundle-stage" className="text-redlog-text-dim">
            {phase.stage === null ? t('bundleView.stage.picking') : t(`bundleView.stage.${phase.stage}`)}
          </p>
        )}
        {phase.at === 'opening' && <p role="status" data-testid="import-bundle-stage" className="text-redlog-text-dim">{t('bundleView.stage.opening')}</p>}
        {phase.at === 'cancelled' && <p role="status" data-testid="import-bundle-cancelled" className="text-redlog-text-dim">{t('bundleView.cancelled')}</p>}
        {phase.at === 'failed' && <p role="alert" data-testid="import-bundle-failed" className="text-redlog-danger">{t('bundleView.failed')}</p>}
        {phase.at === 'refused' && (
          <div role="alert" data-testid="import-bundle-refused" data-stage={phase.stage} data-reason={phase.reason} className="space-y-1">
            <p className="text-redlog-danger">{t(`bundleView.refused.${phase.stage}`)}</p>
            <p data-testid="import-bundle-detail" className="whitespace-pre-wrap font-mono text-redlog-text [overflow-wrap:anywhere]">{phase.detail}</p>
          </div>
        )}
        {phase.at === 'open-refused' && (
          <div role="alert" data-testid="import-bundle-open-refused" data-error={phase.error} className="space-y-1">
            <p className="text-redlog-danger">{t(`bundleView.openRefused.${phase.error}`)}</p>
            {phase.problems.length > 0 && (
              <ul className="space-y-0.5 font-mono text-redlog-text [overflow-wrap:anywhere]">
                {phase.problems.map((p, i) => <li key={i}>{p}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-3 border-t border-redlog-border-subtle bg-redlog-elevated/40 px-6 py-3.5">
        {phase.at === 'importing'
          ? <Button type="button" level="secondary" data-testid="import-bundle-cancel" onClick={cancel}>{t('bundleView.cancelImport')}</Button>
          : <Button type="button" level="secondary" disabled={busy} onClick={close}>{t('common.cancel')}</Button>}
        <Button type="button" level="secondary" data-testid="import-bundle-pick-file" disabled={busy} onClick={() => void start('file')}>{t('bundleView.pickFile')}</Button>
        <Button ref={pickRef} level="primary" data-testid="import-bundle-pick" disabled={busy} onClick={() => void start('folder')}>
          {phase.at === 'ready' ? t('bundleView.pick') : t('bundleView.pickAnother')}
        </Button>
      </div>
    </Modal>
  )
}
