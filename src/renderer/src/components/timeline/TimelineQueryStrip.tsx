import type { ParseOutcome } from '../../../../core/query/contract'
import { QueryReadout } from '../QueryReadout'
import { StripAlert } from './TimelineStatusStrips'
import { formatTime } from '../../lib/time'

type T = (key: string, vars?: Record<string, string | number>) => string

export type EarlierMatches =
  | { state: 'none' } | { state: 'pending' } | { state: 'ok'; count: number; nearestId: string | null } | { state: 'failed' }
export type LoadBack =
  | { state: 'loading'; loaded: number } | { state: 'cancelled' } | { state: 'failed'; eventId: string } | null

/** Spec 038: what the Timeline could not do, said where the operator is
 *  looking. A failed read is never shown as fewer rows (FR-010), and a row the
 *  filter excludes is never shown as if it matched (FR-004). The filter box
 *  (US3) says how its input was read, whether it is still being checked,
 *  whether the check failed, and how many matches lie past what is drawn. */
export function TimelineQueryStrip({
  parseOutcome, queried, boxState, matchCount, hiddenByCollapse, earlier, loadBack, pageFailed, liveFailed, outsideFilter, lastReadAt = null,
  onRetryQuery, onLoadEarlier, onRetryEarlier, onDismissLoadBack, onRetryLoadBack, onRetryPage, onRetryLive, onDismissOutside, t
}: {
  parseOutcome: ParseOutcome | null
  /** The box holds a query that parsed. */
  queried: boolean
  boxState: string
  matchCount: number
  hiddenByCollapse: number
  earlier: EarlierMatches
  loadBack: LoadBack
  /** A later page failed to load while earlier rows are drawn. */
  pageFailed: boolean
  liveFailed: boolean
  /** When the rows on screen were last read; said beside a failed read
   *  (UI v2 §14 "last known"). */
  lastReadAt?: number | null
  outsideFilter: boolean
  onRetryQuery: () => void
  onLoadEarlier: () => void
  onRetryEarlier: () => void
  onDismissLoadBack: () => void
  onRetryLoadBack: (eventId: string) => void
  onRetryPage: () => void
  onRetryLive: () => void
  onDismissOutside: () => void
  t: T
}): JSX.Element | null {
  if (!(pageFailed || liveFailed || outsideFilter || parseOutcome || loadBack)) return null
  return (
    <div className="px-4 py-1 border-b border-redlog-border/80 flex flex-col gap-0.5 text-xs shrink-0">
      {/* The filter box (spec 038 US3): how the input was read, whether it
          is still being checked, whether the check failed, and how many
          matches lie past what is drawn. */}
      <QueryReadout outcome={parseOutcome} testId="timeline-query" unparsableTitle={t('timeline.queryUnparsable')} />
      {queried && boxState === 'matching' && (
        <span data-testid="timeline-query-matching" role="status" className="text-redlog-text-faint">{t('timeline.matching')}</span>
      )}
      {queried && boxState === 'failed' && (
        <StripAlert testId="timeline-query-failed" message={t('timeline.queryFailed')} t={t}
          onRetry={onRetryQuery} />
      )}
      {queried && boxState === 'matched' && (
        <span data-testid="timeline-match-count" className="sr-only" aria-live="polite">
          {t('timeline.matchCount', { count: matchCount })}
        </span>
      )}
      {queried && hiddenByCollapse > 0 && (
        <span className="text-redlog-text-faint">{t('timeline.hiddenByCollapse', { count: hiddenByCollapse })}</span>
      )}
      {queried && earlier.state === 'ok' && earlier.count > 0 && earlier.nearestId && !loadBack && (
        <button
          data-testid="timeline-earlier-matches"
          onClick={onLoadEarlier}
          className="self-start text-cyan-300 underline decoration-dotted hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400/70 rounded"
        >{t('timeline.earlierMatches', { count: earlier.count })}</button>
      )}
      {queried && earlier.state === 'failed' && (
        <StripAlert testId="timeline-earlier-failed" message={t('timeline.earlierFailed')} t={t}
          onRetry={onRetryEarlier} />
      )}
      {loadBack?.state === 'loading' && (
        <span data-testid="timeline-loadback-progress" role="status" className="text-redlog-text-dim">
          {t('timeline.loadingBack', { count: loadBack.loaded })}
        </span>
      )}
      {loadBack?.state === 'cancelled' && (
        <span data-testid="timeline-loadback-cancelled" role="status" className="text-redlog-text-dim flex items-center gap-2">
          {t('timeline.loadBackCancelled')}
          <button onClick={onDismissLoadBack} aria-label={t('common.cancel')} className="text-redlog-text-faint hover:text-redlog-text leading-none">×</button>
        </span>
      )}
      {loadBack?.state === 'failed' && (
        <StripAlert testId="timeline-loadback-failed" message={t('timeline.loadBackFailed')} t={t}
          onRetry={() => onRetryLoadBack(loadBack.eventId)} />
      )}
      {pageFailed && (
        <StripAlert testId="timeline-page-failed" message={t('timeline.pageFailed')} t={t} onRetry={onRetryPage} />
      )}
      {liveFailed && (
        <StripAlert testId="timeline-live-failed" tone="warn" message={t('timeline.liveAdmissionFailed')} t={t}
          onRetry={onRetryLive} />
      )}
      {(pageFailed || liveFailed) && lastReadAt !== null && (
        <span data-testid="timeline-last-read" className="text-redlog-text-faint">
          {t('timeline.lastRead', { time: formatTime(lastReadAt, { seconds: true }) })}
        </span>
      )}
      {outsideFilter && (
        <div role="status" data-testid="timeline-outside-filter" className="text-redlog-text-dim flex items-center gap-2">
          <span>{t('timeline.outsideFilter')}</span>
          <button
            onClick={onDismissOutside}
            aria-label={t('common.cancel')}
            className="text-redlog-text-faint hover:text-redlog-text leading-none"
          >×</button>
        </div>
      )}
    </div>
  )
}
