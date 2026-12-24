type T = (key: string, vars?: Record<string, string | number>) => string

/** #179: the view toggles in the Timeline toolbar's "more" menu. */
export function TimelineMoreItems({
  collapseAgentTurns, onToggleAgentTurns, hiddenAgentTurnCount, gapCount, compressGaps, onToggleCompressGaps,
  sessionDividers, onToggleSessionDividers, t
}: {
  collapseAgentTurns: boolean
  onToggleAgentTurns: () => void
  hiddenAgentTurnCount: number
  /** Idle gaps long enough to compress; the toggle shows only when there are some, or when it is on. */
  gapCount: number
  compressGaps: boolean
  onToggleCompressGaps: () => void
  sessionDividers: boolean
  onToggleSessionDividers: () => void
  t: T
}): JSX.Element {
  return (
    <>
    <button
      role="menuitemcheckbox"
      aria-checked={collapseAgentTurns}
      onClick={onToggleAgentTurns}
      title={collapseAgentTurns
        ? t('timeline.collapseAgent.hidden', { count: hiddenAgentTurnCount })
        : t('timeline.collapseAgent.hint')}
      className="w-full flex items-center justify-between px-3 py-1.5 text-xs font-mono text-redlog-text hover:bg-white/5"
    >
      <span>{t('timeline.collapseAgent.label')}</span>
      <span className={collapseAgentTurns ? 'text-lime-300' : 'text-redlog-text-faint'}>{collapseAgentTurns ? '✓' : ''}</span>
    </button>
    {(gapCount > 0 || compressGaps) && (
      <button
        role="menuitemcheckbox"
        aria-checked={compressGaps}
        onClick={onToggleCompressGaps}
        title={t('timeline.compressGaps.hint')}
        className="w-full flex items-center justify-between px-3 py-1.5 text-xs font-mono text-redlog-text hover:bg-white/5"
      >
        <span>{t('timeline.compressGaps.label')}{compressGaps && gapCount > 0 ? ` (${gapCount})` : ''}</span>
        <span className={compressGaps ? 'text-cyan-300' : 'text-redlog-text-faint'}>{compressGaps ? '✓' : ''}</span>
      </button>
    )}
    <div className="border-t border-redlog-border/50 my-0.5" />
    <button
      role="menuitemcheckbox"
      aria-checked={sessionDividers}
      onClick={onToggleSessionDividers}
      className="w-full flex items-center justify-between px-3 py-1.5 text-xs font-mono text-redlog-text hover:bg-white/5"
    >
      <span>⋮ {t('timeline.boundaries.toggle')}</span>
      <span className={sessionDividers ? 'text-redlog-cyan' : 'text-redlog-text-faint'}>{sessionDividers ? '✓' : ''}</span>
    </button>
    </>
  )
}
