import { useI18n } from '../../i18n'
import { listRow } from '../../lib/listRow'
import { useAppCounts } from '../../lib/useAppCounts'
import type { TargetsRow } from '../../lib/targetsRoute'
import { FIELD_FOCUS_RING } from '../Button'

/** The left column's two fixed rows, above the targets (UI v2 §10.1): the
 *  whole project's view, then the out-of-scope observations. The second
 *  row's count needs readable rules to be judged against: without them it
 *  shows no number, never 0. A count is never danger red (§21 rule 6). */
export function TargetsFixedRows({ row, rulesKnown, onAll, onObservations }: {
  row: TargetsRow
  /** The rules were read and declare a scope. */
  rulesKnown: boolean
  onAll: () => void
  onObservations: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { scopeObservations } = useAppCounts()
  const item = (id: 'all' | 'observations', label: string, onClick: () => void, trailing?: JSX.Element): JSX.Element => (
    <div className={`${listRow.background} ${row === id ? 'bg-redlog-elevated' : listRow.hover}`}>
      <div className={listRow.rule}>
        <button type="button" data-testid={`targets-row-${id}`} data-targets-row={id} aria-current={row === id ? 'true' : undefined} onClick={onClick}
          className={`flex w-full min-w-0 items-center justify-between gap-2 ${listRow.box} text-left text-sm text-redlog-text ${FIELD_FOCUS_RING}`}>
          <span title={label} className="min-w-0 truncate">{label}</span>
          {trailing}
        </button>
      </div>
    </div>
  )
  return <nav data-testid="targets-fixed-rows" aria-label={t('targetsView.places')} className="mb-3">
    {item('all', t('targetsView.all'), onAll)}
    {item('observations', t('scope.observationsTitle'), onObservations, rulesKnown
      ? <span data-testid="targets-observations-count" className={`shrink-0 font-mono text-xs tabular-nums ${scopeObservations > 0 ? 'text-redlog-warn' : 'text-redlog-text-dim'}`}>{scopeObservations}</span>
      : <span data-testid="targets-observations-count" aria-label={t('targetsScope.noCount')} title={t('targetsScope.noCount')} className="shrink-0 font-mono text-xs text-redlog-text-faint">—</span>)}
  </nav>
}
