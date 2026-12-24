import { Rows3 } from 'lucide-react'
import { Button } from '../Button'
import { Kbd } from '../Kbd'
import { QUICK_MARK_ACCELERATOR } from '../../lib/shortcuts'

type T = (key: string, vars?: Record<string, string | number>) => string

/** A read that failed is a failure, never an empty timeline (Spec 038 FR-010). */
export function TimelineLoadFailed({ error, onRetry, t }: { error: string; onRetry: () => void; t: T }): JSX.Element {
  return (
    <div data-testid="timeline-load-failed" role="alert" className="flex flex-col items-center gap-2 text-center px-8 max-w-md">
      <p className="text-sm text-redlog-danger">{t('timeline.loadFailed')}</p>
      <p className="text-xs text-redlog-text-faint font-mono break-all">{error}</p>
      <button onClick={onRetry} className="text-xs text-redlog-danger underline hover:text-redlog-text">
        {t('common.retry')}
      </button>
    </div>
  )
}

/** Rows are held but the agent-turn collapse hides every one (FR-015): they
 *  are events folded out of view, not a project that recorded nothing. */
export function TimelineAllFolded({ count, onShow, t }: { count: number; onShow: () => void; t: T }): JSX.Element {
  return (
    <div data-testid="timeline-all-folded" role="status" className="flex flex-col items-center gap-2 text-center px-8">
      <p className="text-sm text-redlog-text-dim">{t('timeline.allFolded', { count })}</p>
      <button onClick={onShow} className="text-xs text-redlog-text-dim underline hover:text-redlog-text">
        {t('timeline.showAgentTurns')}
      </button>
    </div>
  )
}

/** Nothing admitted by the shared filter: say which conditions narrow it. */
export function TimelineEmptyFiltered({ conditions, onClearAll, t }: { conditions: string[]; onClearAll: () => void; t: T }): JSX.Element {
  return (
    <div data-testid="timeline-empty-filtered" className="flex flex-col items-center gap-2 text-center px-8">
      <p className="text-sm text-redlog-text-dim">{t('timeline.emptyFiltered')}</p>
      <ul className="text-xs text-redlog-text-faint font-mono">
        {conditions.map((label) => <li key={label}>{label}</li>)}
      </ul>
      <Button size="compact" level="secondary" type="button" onClick={onClearAll}>{t('filter.clearAll')}</Button>
    </div>
  )
}

/** A project with nothing recorded yet. */
export function TimelineNoEvents({ t }: { t: T }): JSX.Element {
  return (
    <div className="flex flex-col items-center gap-3 text-center px-8">
      <div className="w-16 h-16 rounded-full bg-redlog-surface border border-redlog-border flex items-center justify-center">
        <Rows3 size={24} strokeWidth={1.5} aria-hidden className="text-redlog-muted" />
      </div>
      <p className="text-sm text-redlog-text-dim">{t('timeline.noEvents')}</p>
      {/* B9: the one thing an operator can add before anything is captured. */}
      <p data-testid="timeline-empty-marker-hint" className="flex items-center gap-2 text-xs text-redlog-text-faint">
        {t('timeline.emptyMarkerHint')}<Kbd accelerator={QUICK_MARK_ACCELERATOR} />
      </p>
    </div>
  )
}
