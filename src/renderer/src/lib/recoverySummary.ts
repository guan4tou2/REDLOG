import type { RecoverySummaryReport } from '../../../preload/api-contract'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** Spec 073 FR-039a: one sentence for the toast after a recovery, from its
 *  report: rows kept and unreadable, breaks in the chain, signing-key changes
 *  kept and, from the key cache, missing. The report file has the detail. */
export function recoverySummary(report: RecoverySummaryReport, t: Translate): string {
  const kept = report.tables.reduce((n, x) => n + x.kept, 0)
  const lost = report.tables.reduce((n, x) => n + x.unreadable.reduce((m, u) => m + (u.to === null ? 0 : u.to - u.from + 1), 0), 0)
  const openEnded = report.tables.some((x) => x.endUnknown || x.unreadable.some((u) => u.to === null) || x.error !== undefined)
  const parts = [t('project.recoverSummary', {
    kept, lost, breaks: report.chain.breaks.length, keys: report.keyChanges.kept.length, files: report.files.unreadable.length
  })]
  if (report.keyChanges.missing) parts.push(t('project.recoverKeysMissing', { n: report.keyChanges.missing }))
  if (openEnded) parts.push(t('project.recoverEndUnknown'))
  parts.push(t('project.recoverHowToUse'))
  return parts.join(' ')
}
