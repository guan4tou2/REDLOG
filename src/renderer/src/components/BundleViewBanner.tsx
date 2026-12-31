// C3.2(a) PR B2c: the banner of an open bundle view, worded as #315
// "Verdict wording" says. The verdict is the one the import reached (its
// view-complete.json), and the banner says when. Fingerprints come first,
// then the operator id the bundle claims for each. Every bundle string is
// plain text.

import { useEffect, useState } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import { Button } from './Button'
import { ReexportDialog } from './ReexportDialog'
import { useI18n } from '../i18n'
import { useBundleView, useInexact } from '../lib/bundleView'
import { formatDateTime } from '../lib/time'
import { GATE_BREACHED_EVENT } from '../../../core/gate-refusal'

const fp = (hex: string): string => `sha256:${hex}`

export function BundleViewBanner({ onClose }: { onClose: () => Promise<boolean> }): JSX.Element | null {
  const { t } = useI18n()
  const { info, withheldTotal } = useBundleView()
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [reexporting, setReexporting] = useState(false)
  if (!info) return null
  const s = info.summary
  const category = s?.category ?? null
  const verdict = category === 'verified' ? t('bundleView.verdict.verified')
    : category === 'notAuthenticated' ? t('bundleView.verdict.notAuthenticated')
      : category === 'keyChangeUnendorsed' ? t('bundleView.verdict.keyChangeUnendorsed')
        : t('bundleView.verdict.unknown')
  const unsafe = category !== 'verified'
  const keysShown = !!s && s.v === 2 && (category === 'verified' ? s.signers.length > 0 : category === 'keyChangeUnendorsed' && s.keyChanges.length > 0)
  const close = (): void => {
    if (closing) return
    setClosing(true)
    // On failure the view stays open, so Close view works again.
    void onClose().then((closed) => { if (!closed) setClosing(false) }, () => setClosing(false))
  }
  return (
    <section data-testid="bundle-view-banner" data-category={category ?? 'unknown'} aria-label={t('bundleView.bannerLabel')}
      className={`shrink-0 border-b px-pad py-2 text-sm ${unsafe ? 'border-redlog-warn/40 bg-redlog-warn/10' : 'border-redlog-border-subtle bg-redlog-elevated/40'}`}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 space-y-1">
          <p data-testid="bundle-view-verdict" className={unsafe ? 'text-redlog-warn' : 'text-redlog-text'}>{verdict}</p>
          <p data-testid="bundle-view-meta" className="text-xs text-redlog-text-dim">
            {s && s.completedAt > 0 ? t('bundleView.verifiedAt', { when: formatDateTime(s.completedAt) }) : t('bundleView.verifiedAtUnknown')}
            {withheldTotal > 0 && <span data-testid="bundle-view-withheld" className="ml-3">{t('bundleView.withheldCount', { count: withheldTotal })}</span>}
            {s && s.loggedWithheld > 0 && <span data-testid="bundle-view-withheld-logged" className="ml-3">{t('bundleView.withheldLoggedCount', { count: s.loggedWithheld })}</span>}
            {s && s.inexact > 0 && <span data-testid="bundle-view-inexact" className="ml-3">{t('bundleView.inexactCount', { count: s.inexact })}</span>}
          </p>
          {s && s.v === 1 && category !== 'notAuthenticated' && <p data-testid="bundle-view-keys-unrecorded" className="text-xs text-redlog-text-dim">{t('bundleView.keysUnrecorded')}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {keysShown && (
            <Button size="compact" level="quiet" data-testid="bundle-view-keys-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? <CaretDown size={16} aria-hidden /> : <CaretRight size={16} aria-hidden />}
              {t('bundleView.keys')}
            </Button>
          )}
          <Button size="compact" level="quiet" data-testid="bundle-view-reexport" disabled={closing} onClick={() => setReexporting(true)}>{t('bundleView.reexport.open')}</Button>
          <Button size="compact" data-testid="bundle-view-close" disabled={closing || reexporting} onClick={close}>{t('bundleView.close')}</Button>
        </div>
      </div>
      {open && s && category === 'verified' && (
        <ul data-testid="bundle-view-signers" className="mt-2 space-y-1 text-xs">
          {s.signers.map((k, i) => (
            <li key={`${k.fingerprint}:${i}`} className="[overflow-wrap:anywhere]">
              <span className="font-mono text-redlog-text">{fp(k.fingerprint)}</span>
              <span className="ml-3 text-redlog-text-dim">{t('bundleView.operatorClaimed', { id: k.operatorId })}</span>
            </li>
          ))}
          {s.signersMore > 0 && <li className="text-redlog-text-faint">{t('bundleView.more', { count: s.signersMore })}</li>}
        </ul>
      )}
      {open && s && category === 'keyChangeUnendorsed' && (
        <ul data-testid="bundle-view-key-changes" className="mt-2 space-y-2 text-xs">
          {s.keyChanges.filter((c) => !c.endorsed).map((c, i) => (
            <li key={`${c.next}:${i}`} className="space-y-0.5 [overflow-wrap:anywhere]">
              <p className="text-redlog-text-dim">{t('bundleView.operatorClaimed', { id: c.operatorId })}</p>
              <p><span className="text-redlog-text-dim">{t('bundleView.oldKey')}</span> <span className="font-mono text-redlog-text">{c.previous ? fp(c.previous) : t('bundleView.noKey')}</span></p>
              <p><span className="text-redlog-text-dim">{t('bundleView.newKey')}</span> <span className="font-mono text-redlog-text">{fp(c.next)}</span></p>
              <p className="text-redlog-warn">{t('bundleView.notEndorsed')}</p>
            </li>
          ))}
          {s.keyChangesMore > 0 && <li className="text-redlog-text-faint">{t('bundleView.more', { count: s.keyChangesMore })}</li>}
        </ul>
      )}
      <ReexportDialog viewId={reexporting ? info.id : null} onClose={() => setReexporting(false)} />
    </section>
  )
}

/** After the gate's audit found IPC registered around it while a view was
 *  open (#315 item 9), every call but app:quit answers ipc-gate-breached, and
 *  closing the view is refused too: the preload announces it with
 *  GATE_BREACHED_EVENT, and this says so, with the one way out, Quit. */
export function GateBreachedBanner(): JSX.Element | null {
  const { t } = useI18n()
  const [breached, setBreached] = useState(false)
  useEffect(() => {
    const on = (): void => setBreached(true)
    window.addEventListener(GATE_BREACHED_EVENT, on)
    return () => window.removeEventListener(GATE_BREACHED_EVENT, on)
  }, [])
  if (!breached) return null
  return (
    <section role="alert" data-testid="gate-breached-banner" className="shrink-0 border-b border-redlog-danger/40 bg-redlog-danger/10 px-pad py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-redlog-danger">{t('bundleView.breached.title')}</p>
          <p className="text-xs text-redlog-text-dim">{t('bundleView.breached.body')}</p>
        </div>
        <Button size="compact" data-testid="gate-breached-quit" onClick={() => window.redlog.app.quit()}>{t('bundleView.breached.quit')}</Button>
      </div>
    </section>
  )
}

/** In place of Targets while a view is open (#315 "PR 1 scope"). */
export function TargetsNotInView(): JSX.Element {
  const { t } = useI18n()
  return <p data-testid="targets-not-in-view" className="p-pad text-sm text-redlog-text-dim">{t('bundleView.targetsUnavailable')}</p>
}

/** On a bundle view's row that holds a value accepted on purpose (#315 B1):
 *  an integer rounded when it was captured, or text that is not valid
 *  Unicode. Nothing outside a view. */
export function InexactMarker({ eventId }: { eventId: string | null | undefined }): JSX.Element | null {
  const { t } = useI18n()
  const reasons = useInexact(eventId)
  if (!reasons.length) return null
  return (
    <ul data-testid="bundle-view-inexact-marker" className="mt-2 space-y-0.5 text-xs text-redlog-warn">
      {reasons.map((r) => <li key={r}>{t(r === 'lone-surrogate' ? 'bundleView.inexact.surrogate' : 'bundleView.inexact.integer')}</li>)}
    </ul>
  )
}
