import { useEffect, useRef } from 'react'
import { Button } from './Button'
import { useI18n } from '../i18n'
import { useSharedFilter } from '../lib/FilterContext'
import { formatDateTime, useDisplayZone } from '../lib/time'
import { useReadState, type ReadState } from '../lib/readState'
import { SCROLL_GUTTER } from '../lib/pageLayout'
import { OPEN_EXPORT_EVENT, EXPORT_DONE_EVENT } from '../lib/exportScope'
import { addArtifactsWithFeedback } from '../lib/addArtifacts'
import { usePasteScreenshot } from '../lib/pasteScreenshot'
import { useProjectReadOnly } from '../lib/shellStore'
import type { ExportDelivery } from '../../../core/export-delivery'

// The Evidence page's body, under the header that holds verification: what the
// project holds (a count line: files and marks open the Activity page with
// that source chosen, screens opens the Screens view, and recordings are text,
// as there is no list of them), then the last export and the one button that
// opens the export dialog. The dialog and the call that writes the file stay
// in ExportMenu.

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** The kinds this page counts from events; a batch with none of them changes no number here. */
const COUNTED_KINDS: ReadonlySet<string> = new Set(['screenshot', 'file_transfer', 'marker'])

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p

function Count({ label, read, t }: { label: string; read: ReadState<number>; t: Translate }): JSX.Element {
  return <span className="whitespace-nowrap">
    {label}{' '}
    {typeof read.value === 'number'
      ? <span className="font-mono tabular-nums text-redlog-text">{read.value.toLocaleString()}</span>
      : <span className="font-mono text-redlog-text" title={read.phase === 'failed' ? t('evidence.readFailed') : undefined}>—</span>}
  </span>
}

function LastExport({ read, t }: { read: ReadState<ExportDelivery | null>; t: Translate }): JSX.Element {
  if (read.phase === 'failed' && !read.value) return <span>{t('export.recentFailed')}</span>
  const d = read.value
  if (!d) return <span>{read.phase === 'loading' ? '' : t('evidence.exportNone')}</span>
  return <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
    <span className="font-mono tabular-nums">{formatDateTime(d.completedAt, { seconds: true })}</span>
    <span className="min-w-0 break-all font-mono" title={d.artifactPath}>{baseName(d.artifactPath)}</span>
    <span>{d.format === 'bundle' ? t('export.bundle') : d.format.toUpperCase()}</span>
    {d.counts && <span className="font-mono tabular-nums">{t('settings.integrityEvents', { n: d.counts.included.toLocaleString() })}</span>}
    {d.availability !== 'available' && <span>{t(d.availability === 'missing' ? 'export.artifactMissing' : 'export.artifactUnavailable')}</span>}
  </span>
}

export function EvidencePage({ onNavigate, onOpenActivityKind, onOpenEvent, targetId = null }: {
  onNavigate: (view: string) => void
  /** One target's evidence (UI v2 PR 3b): the counts read target_id by the
   *  one target predicate, so they agree with the Targets list. Recordings
   *  belong to no target and are counted only for the whole project. */
  targetId?: string | null
  /** Open the Activity page with this source chosen. */
  onOpenActivityKind: (agentType: 'file_transfer' | 'marker') => void
  onOpenEvent: (id: string, ts: number) => void
}): JSX.Element {
  const { t } = useI18n()
  // Read-only keeps the button in place, disabled, with the reason (§10.2).
  const readOnly = useProjectReadOnly()
  useDisplayZone()
  // A2: ⌘V / Ctrl+V stores the clipboard's image as a screenshot.
  const pasteRoot = useRef<HTMLDivElement>(null)
  usePasteScreenshot(pasteRoot, t)
  // Activity reads the shared target: a target's count opens it on that
  // target, as the target's own "Open in Activity" does.
  const { setTargetId } = useSharedFilter()
  const openKind = (agentType: 'file_transfer' | 'marker'): void => {
    if (targetId) setTargetId(targetId)
    onOpenActivityKind(agentType)
  }
  const of = (agentType: string): { agentType: string; targetId?: string } => ({ agentType, ...(targetId ? { targetId } : {}) })
  const files = useReadState(() => window.redlog.events.count({ filter: of('file_transfer') }), true, [targetId])
  const shots = useReadState(() => window.redlog.events.count({ filter: of('screenshot') }), true, [targetId])
  const marks = useReadState(() => window.redlog.events.count({ filter: of('marker') }), true, [targetId])
  const casts = useReadState(async () => (await window.redlog.events.castIndexStatus()).total, !targetId)
  const recent = useReadState<ExportDelivery | null>(async () => {
    const r = await window.redlog.data.recentExport()
    if (!r.ok) throw new Error(r.error)
    return r.delivery
  })
  const { retry: rereadFiles } = files
  const { retry: rereadShots } = shots
  const { retry: rereadMarks } = marks
  const { retry: rereadRecent } = recent
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    window.addEventListener(EXPORT_DONE_EVENT, rereadRecent)
    // One read per burst of new events, not one per batch.
    const unsub = window.redlog.events.onNewBatch((events) => {
      if (!events.some((e) => COUNTED_KINDS.has(e.agentType))) return
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => { rereadFiles(); rereadShots(); rereadMarks() }, 1000)
    })
    return () => { window.removeEventListener(EXPORT_DONE_EVENT, rereadRecent); unsub(); if (timer.current) clearTimeout(timer.current) }
  }, [rereadFiles, rereadShots, rereadMarks, rereadRecent])

  return <div ref={pasteRoot} data-testid="evidence-page" className={`h-full min-h-0 overflow-auto px-pad py-3 ${SCROLL_GUTTER}`}>
    <div className="space-y-4 text-sm text-redlog-text-dim">
      <section data-testid="evidence-count-line" aria-label={t('sidebar.evidence')} className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Button level="quiet" data-testid="evidence-count-files" onClick={() => openKind('file_transfer')}
            className="gap-2 text-redlog-text-dim">
            <Count label={t('timeline.files')} read={files.state} t={t} />
          </Button>
          <Button level="quiet" data-testid="evidence-count-marks" onClick={() => openKind('marker')}
            className="gap-2 text-redlog-text-dim">
            <Count label={t('timeline.markers')} read={marks.state} t={t} />
          </Button>
          <Button level="quiet" data-testid="evidence-count-screens" onClick={() => onNavigate('screenshots')}
            className="gap-2 text-redlog-text-dim">
            <Count label={t('sidebar.screens')} read={shots.state} t={t} />
          </Button>
          {!targetId && <span data-testid="evidence-count-casts">
            <Count label={t('export.attachments.kind.cast')} read={casts.state} t={t} />
          </span>}
        </div>
        <Button level="quiet" data-testid="evidence-add-file" disabled={readOnly} title={readOnly ? t('shell.readOnlyBlocked') : undefined} onClick={() => { void addArtifactsWithFeedback(t, onOpenEvent) }}>{t('artifacts.add')}</Button>
      </section>
      {targetId && <p data-testid="evidence-target-note" className="text-xs text-redlog-text-faint">{t('targetsView.untargetedNote')}</p>}
      <section data-testid="evidence-export" aria-label={t('export.title')} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 border-t border-redlog-border pt-3">
        <dl className="m-0 grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4">
          <dt className="text-redlog-text-faint">{t('export.recent')}</dt>
          <dd data-testid="evidence-last-export" className="m-0 min-w-0"><LastExport read={recent.state} t={t} /></dd>
        </dl>
        <Button level="primary" data-testid="evidence-export-button" onClick={() => window.dispatchEvent(new Event(OPEN_EXPORT_EVENT))}>{t('export.title')}</Button>
      </section>
    </div>
  </div>
}
