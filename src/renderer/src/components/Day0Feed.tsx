// UI v2 §11 (P0-8): an empty project's Feed shows the Day-0 cards in place of
// its list. The cards are FirstRunView's own steps, unchanged, each with its
// state; the ten sources stay behind its disclosure as the capture card.
import { useCallback, useEffect } from 'react'
import { useI18n } from '../i18n'
import { FirstRunView } from './FirstRunView'
import { CaptureHealthCard } from './CaptureHealth'
import { useCaptureHealthState } from '../lib/useCaptureHealth'
import { captureUnknownLine } from '../lib/captureUnknown'
import { readDay0Choices, writeDay0Choices } from '../lib/day0Store'
import { createThrottledRead } from '../lib/throttledRead'

export function Day0Feed({ projectId, onNavigate }: { projectId: string; onNavigate: (view: string) => void }): JSX.Element {
  const { t } = useI18n()
  const { health: capture, status, lastOkAt, refresh } = useCaptureHealthState()
  const unknown = status === 'unknown' ? captureUnknownLine(t, capture, lastOkAt) : undefined
  // The card follows live batches at most once a second, as the dashboard's
  // did: its next step changes once the first command lands.
  useEffect(() => {
    const live = createThrottledRead({ read: () => { refresh(); return Promise.resolve() }, minIntervalMs: 1000 })
    const unsub = window.redlog.events.onNewBatch(() => live.request())
    return () => { unsub(); live.dispose() }
  }, [refresh])
  // Every card verified or put off: the Feed's live list takes over (§11).
  const onDone = useCallback(() => {
    const now = readDay0Choices(projectId)
    if (!now.done) writeDay0Choices(projectId, { ...now, done: true, reopened: false })
  }, [projectId])
  return (
    <div data-testid="day0-feed" className="h-full min-h-0">
      <FirstRunView
        projectId={projectId}
        onNavigate={onNavigate}
        onDone={onDone}
        aiConfigured={!!capture?.sources?.some((src) => src.id.startsWith('agent-') && src.state === 'ready')}
        renderCaptureCard={() => (capture
          ? <CaptureHealthCard capture={capture} unknown={unknown} projectId={projectId} onNavigate={onNavigate} onRefresh={refresh} />
          : <></>)}
      />
    </div>
  )
}
