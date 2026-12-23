import { useState } from 'react'
import { Button } from './Button'
import { useI18n } from '../i18n'
import type { RuntimePreflight } from '../../../preload/api-contract'

/** #175: the screenshot permission, said before the first ⌘⇧2 rather than
 *  after it. macOS lets a denied app capture anyway, and hands back the
 *  wallpaper without a single window, so the miss would otherwise surface
 *  mid-engagement as a screenshot that shows nothing. Nothing here blocks:
 *  the page re-checks when the window regains focus, so coming back from
 *  System Settings clears it. */
export function ScreenRecordingNotice({ preflight }: { preflight: RuntimePreflight | null }): JSX.Element | null {
  const { t } = useI18n()
  const [openFailed, setOpenFailed] = useState(false)
  const p = preflight?.screenRecording
  if (!p) return null
  if (p.state === 'unknown' && preflight?.platform === 'darwin') {
    return <p data-testid="first-run-screen-recording-ask" className="text-xs text-redlog-text-faint">{t('firstRun.screenRecording.firstAsk')}</p>
  }
  if (p.state !== 'missing') return null
  const fix = p.fix?.kind === 'open' ? p.fix : null
  const open = async (): Promise<void> => {
    if (!fix) return
    const r = await window.redlog.capture.openPrerequisiteFix(fix.url).catch(() => ({ ok: false }))
    setOpenFailed(!r.ok)
  }
  return (
    <div data-testid="first-run-screen-recording" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-redlog-border px-3 py-2 text-xs">
      <div className="min-w-0 space-y-0.5">
        <p className="text-redlog-warn">{t('firstRun.screenRecording.missing')}</p>
        <p className="text-redlog-text-dim">{t('firstRun.screenRecording.relaunch')}</p>
        {openFailed && <p role="alert" className="text-redlog-warn">{t('firstRun.screenRecording.openFailed')}</p>}
      </div>
      {fix && <Button level="secondary" size="compact" data-testid="first-run-screen-recording-open" onClick={() => { void open() }}>{t('capture.prereq.openSettings')}</Button>}
    </div>
  )
}
