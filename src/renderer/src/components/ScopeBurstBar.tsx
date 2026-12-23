import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { useAppCounts } from '../lib/useAppCounts'
import { INITIAL_BURST, observe, snooze, type BurstState } from '../lib/scopeBurst'
import { toggleRecordingWithFeedback } from '../lib/recordingToggle'
import { Button } from './Button'

/** A1: one quiet line under the title bar when several out-of-scope targets
 *  arrive in a short time. It names the project being recorded and offers the
 *  two ways out; "keep recording" quiets it for half an hour. It never pauses
 *  or switches on its own. */
export function ScopeBurstBar({ projectName, recording, onSwitchProject }: {
  projectName: string
  recording: boolean | null
  onSwitchProject: () => void
}): JSX.Element | null {
  const { t } = useI18n()
  const { scopeObservations, loading } = useAppCounts()
  const burst = useRef<BurstState>(INITIAL_BURST)
  const [asking, setAsking] = useState(false)

  useEffect(() => {
    if (loading) return
    const next = observe(burst.current, scopeObservations, Date.now())
    burst.current = next.state
    if (next.ask) setAsking(true)
  }, [scopeObservations, loading])

  // A pause already answers the question.
  useEffect(() => { if (recording === false) setAsking(false) }, [recording])

  if (!asking || recording !== true) return null
  const keep = (): void => { burst.current = snooze(burst.current, Date.now()); setAsking(false) }
  return (
    <div role="status" data-testid="scope-burst-bar" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-redlog-border-subtle bg-redlog-surface px-4 py-1.5 text-xs text-redlog-text-dim">
      <span className="min-w-0 flex-1">{t('scopeBurst.question', { project: projectName })}</span>
      <Button level="secondary" size="compact" data-testid="scope-burst-switch" onClick={() => { setAsking(false); onSwitchProject() }}>{t('scopeBurst.switch')}</Button>
      <Button level="secondary" size="compact" data-testid="scope-burst-pause" onClick={() => { setAsking(false); void toggleRecordingWithFeedback(t) }}>{t('scopeBurst.pause')}</Button>
      <Button level="quiet" size="compact" data-testid="scope-burst-keep" onClick={keep}>{t('scopeBurst.keep')}</Button>
    </div>
  )
}
