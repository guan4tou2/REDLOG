// C3.2(a) PR B2d-2: re-export a bundle view as a new bundle. The dialog
// offers what main reads for this view (bundleView:reexportSigners): the
// operators this machine can sign as, with their key fingerprints, and the
// live projects whose mask words can be used. Main checks the choice again,
// asks for the output folder in a native dialog, and runs the re-export in
// its worker; the renderer never sends a path. Answers are codes only.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal } from './Modal'
import { Button } from './Button'
import { useI18n } from '../i18n'
import type { ReexportChoices, ReexportResult } from '../../../main/ipc/bundle-view'

type Ready = Extract<ReexportChoices, { ok: true }>
type Phase =
  | { at: 'loading' }
  | { at: 'load-failed' }
  | { at: 'not-found' }
  | { at: 'ready' }
  | { at: 'running' }
  | { at: 'done'; folder: string; signed: boolean }
  | { at: 'refused'; error: string }
  | { at: 'cancelled' }
  | { at: 'failed' }

/** The value of the mask source select for "built-in rules only". */
const BUILT_IN = ''

/** A fingerprint short enough for a select option; the full one is its title. */
const shortFp = (hex: string): string => `sha256:${hex.slice(0, 16)}`

export function ReexportDialog({ viewId, onClose }: { viewId: string | null; onClose: () => void }): JSX.Element | null {
  const { t } = useI18n()
  const [phase, setPhase] = useState<Phase>({ at: 'loading' })
  const [choices, setChoices] = useState<Ready | null>(null)
  const [operatorId, setOperatorId] = useState<string>('')
  const [maskProject, setMaskProject] = useState<string>(BUILT_IN)
  const [unsignedAnyway, setUnsignedAnyway] = useState(false)
  const startRef = useRef<HTMLButtonElement | null>(null)
  const open = viewId !== null
  const running = phase.at === 'running'

  const load = useCallback(async (id: string): Promise<void> => {
    setPhase({ at: 'loading' })
    setChoices(null)
    let got: ReexportChoices
    try { got = await window.redlog.bundleView.reexportSigners(id) } catch { setPhase({ at: 'load-failed' }); return }
    if (!got || !got.ok) { setPhase({ at: got && got.error === 'not-found' ? 'not-found' : 'load-failed' }); return }
    setChoices(got)
    setOperatorId(got.defaultOperatorId ?? got.operators[0]?.id ?? '')
    setMaskProject(got.defaultProjectId ?? BUILT_IN)
    setUnsignedAnyway(false)
    setPhase({ at: 'ready' })
  }, [])

  useEffect(() => { if (viewId) void load(viewId) }, [viewId, load])

  if (!open) return null
  const signs = !!choices && choices.sourceSigned && choices.operators.length > 0
  const blocked = choices?.blocked ?? null
  // A signed source with no key here: unsigned would verify weaker than the source.
  const weaker = !!choices && choices.sourceSigned && choices.operators.length === 0

  const start = async (): Promise<void> => {
    if (!viewId || !choices || running || blocked || (weaker && !unsignedAnyway)) return
    setPhase({ at: 'running' })
    let result: ReexportResult
    try {
      result = await window.redlog.bundleView.reexport(viewId, { operatorId: signs ? operatorId : null, maskProjectId: maskProject === BUILT_IN ? null : maskProject, ...(weaker ? { unsignedAnyway } : {}) })
    } catch { setPhase({ at: 'failed' }); return }
    if (result.ok) { setPhase({ at: 'done', folder: result.folder, signed: result.signed }); return }
    if (result.error === 'not-picked') setPhase({ at: 'ready' })
    else if (result.error === 'cancelled') setPhase({ at: 'cancelled' })
    else if (result.error === 'reexport-failed') setPhase({ at: 'failed' })
    else setPhase({ at: 'refused', error: result.error })
  }
  const cancel = (): void => { void window.redlog.bundleView.reexportCancel().catch(() => {}) }
  const close = (): void => { if (!running) onClose() }
  const formShown = !!choices && phase.at !== 'loading' && phase.at !== 'load-failed' && phase.at !== 'not-found'

  return (
    <Modal open={open} onClose={close} label={t('bundleView.reexport.title')} initialFocus={startRef} dismissOnBackdrop={!running} testId="reexport-dialog"
      panelClassName="w-full max-w-xl m-4 flex max-h-[calc(92vh/var(--app-zoom,0.9))] flex-col rounded-xl border border-redlog-border-subtle bg-redlog-surface shadow-2xl">
      <div className="shrink-0 border-b border-redlog-border-subtle px-6 py-4">
        <h2 className="text-sm font-semibold text-redlog-text">{t('bundleView.reexport.title')}</h2>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-5 text-xs">
        {phase.at === 'loading' && (
          <div role="status" aria-label={t('bundleView.reexport.loading')} data-testid="reexport-status" data-state="loading" className="space-y-2">
            {[0, 1].map((row) => <div key={row} className="h-8 rounded bg-redlog-elevated" />)}
          </div>
        )}
        {phase.at === 'load-failed' && (
          <div role="alert" data-testid="reexport-status" data-state="load-failed" className="flex flex-wrap items-center gap-2">
            <p className="text-redlog-danger">{t('bundleView.reexport.loadFailed')}</p>
            <Button size="compact" level="quiet" onClick={() => { if (viewId) void load(viewId) }}>{t('common.retry')}</Button>
          </div>
        )}
        {phase.at === 'not-found' && <p role="alert" data-testid="reexport-status" data-state="not-found" className="text-redlog-danger">{t('bundleView.reexport.refused.not-found')}</p>}
        {formShown && choices && (
          <>
            {blocked && <p role="alert" data-testid="reexport-blocked" data-reason={blocked} className="text-redlog-danger">{t(`bundleView.reexport.refused.${blocked}`)}</p>}
            {signs ? (
              <label className="block space-y-1">
                <span className="text-redlog-text-dim">{t('bundleView.reexport.operator')}</span>
                <select data-testid="reexport-operator" value={operatorId} disabled={running} onChange={(e) => setOperatorId(e.target.value)}
                  className="block w-full rounded border border-redlog-border bg-redlog-elevated px-2 py-1 text-sm text-redlog-text">
                  {choices.operators.map((o) => <option key={o.id} value={o.id} title={`sha256:${o.fingerprint}`}>{`${o.id}  ${shortFp(o.fingerprint)}`}</option>)}
                </select>
              </label>
            ) : weaker ? (
              <div className="space-y-1">
                <p data-testid="reexport-unsigned" data-weaker="true" className="text-redlog-warn">{t('bundleView.reexport.unsignedWeaker')}</p>
                <label className="flex items-center gap-2 text-redlog-text">
                  <input type="checkbox" data-testid="reexport-unsigned-anyway" checked={unsignedAnyway} disabled={running} onChange={(e) => setUnsignedAnyway(e.target.checked)} />
                  <span>{t('bundleView.reexport.unsignedAnyway')}</span>
                </label>
              </div>
            ) : (
              <p data-testid="reexport-unsigned" className="text-redlog-warn">{t('bundleView.reexport.unsigned')}</p>
            )}
            <label className="block space-y-1">
              <span className="text-redlog-text-dim">{t('bundleView.reexport.maskSource')}</span>
              <select data-testid="reexport-mask-source" value={maskProject} disabled={running} onChange={(e) => setMaskProject(e.target.value)}
                className="block w-full rounded border border-redlog-border bg-redlog-elevated px-2 py-1 text-sm text-redlog-text">
                {choices.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                <option value={BUILT_IN}>{t('bundleView.reexport.maskBuiltIn')}</option>
              </select>
              <span className="block text-redlog-text-dim">{t('bundleView.reexport.maskHelp')}</span>
            </label>
            <p data-testid="reexport-attachments" className="text-redlog-text">{t('bundleView.reexport.attachments')}</p>
            <p data-testid="reexport-logged" className="text-redlog-text">{t('bundleView.reexport.logged')}</p>
          </>
        )}
        {phase.at === 'running' && <p role="status" data-testid="reexport-result" data-state="running" className="text-redlog-text-dim">{t('bundleView.reexport.running')}</p>}
        {phase.at === 'done' && (
          <p role="status" data-testid="reexport-result" data-state="done" className="text-redlog-text [overflow-wrap:anywhere]">
            {t(phase.signed ? 'bundleView.reexport.done' : 'bundleView.reexport.doneUnsigned', { folder: phase.folder })}
          </p>
        )}
        {phase.at === 'cancelled' && <p role="status" data-testid="reexport-result" data-state="cancelled" className="text-redlog-text-dim">{t('bundleView.reexport.cancelled')}</p>}
        {phase.at === 'failed' && <p role="alert" data-testid="reexport-result" data-state="failed" className="text-redlog-danger">{t('bundleView.reexport.failed')}</p>}
        {phase.at === 'refused' && (
          <p role="alert" data-testid="reexport-result" data-state="refused" data-error={phase.error} className="text-redlog-danger">{t(`bundleView.reexport.refused.${phase.error}`)}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-3 border-t border-redlog-border-subtle bg-redlog-elevated/40 px-6 py-3.5">
        {running
          ? <Button type="button" level="secondary" data-testid="reexport-cancel" onClick={cancel}>{t('bundleView.reexport.cancel')}</Button>
          : <Button type="button" level="secondary" data-testid="reexport-close" onClick={close}>{t('common.close')}</Button>}
        {phase.at !== 'done' && (
          <Button ref={startRef} level="primary" data-testid="reexport-start" disabled={!formShown || running || !!blocked || (signs && !operatorId) || (weaker && !unsignedAnyway)} onClick={() => void start()}>
            {t('bundleView.reexport.start')}
          </Button>
        )}
      </div>
    </Modal>
  )
}
