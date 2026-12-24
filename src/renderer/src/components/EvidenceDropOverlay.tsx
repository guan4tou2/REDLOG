type Translate = (key: string, vars?: Record<string, string | number>) => string

/** Files a drag carries, as far as the drag says: Chromium lists the items
 *  during dragover but not their names, and some sources list none (0). */
export function draggedFileCount(dt: Pick<DataTransfer, 'items'> | null): number {
  return [...(dt?.items ?? [])].filter((i) => i.kind === 'file').length
}

/** What happens if the operator lets go: which project, how many files,
 *  that each is hashed, and that nothing is copied before they confirm. */
export function EvidenceDropOverlay({ project, count, t }: { project: string; count: number; t: Translate }): JSX.Element {
  return (
    <div data-testid="evidence-drop-overlay" className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-lg border-2 border-dashed border-redlog-accent/60 bg-redlog-bg/85">
      <div className="max-w-md space-y-1 px-6 text-center">
        <p className="text-sm text-redlog-text">{t('artifacts.dropHere', { project })}</p>
        <p data-testid="evidence-drop-detail" className="text-xs text-redlog-text-dim">
          {count > 0 ? t('artifacts.dropHereCount', { count }) : t('artifacts.dropHereHash')}
        </p>
      </div>
    </div>
  )
}
