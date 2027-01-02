import { useId, useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import type { ExportDelivery } from '../../../core/export-delivery'
import { Button, TITLEBAR_CONTROL, TITLEBAR_ICON } from './Button'
import { useCompactShell } from '../hooks/useNarrowViewport'
import { CaretDown, DownloadSimple, X } from '@phosphor-icons/react'
import { useI18n } from '../i18n'
import { ExportTranscripts } from './ExportTranscripts'
import { useFocusTrap } from '../lib/useFocusTrap'
import { toast } from './Toast'
import { useViewExport, OPEN_EXPORT_EVENT, EXPORT_DONE_EVENT } from '../lib/exportScope'
import { pickedSubset, PINNED_EXPORT_SOURCE } from '../lib/pinBasket'
import { formatDateTime } from '../lib/time'
import { useEscapeLayer } from '../lib/escapeStack'
import { useSharedFilter, toEventFilter } from '../lib/FilterContext'
import { capabilitiesFor } from '../../../core/export-capabilities'
import { selectionConditions, subsetNarrows, subsetSummary } from '../lib/exportSubsetText'
import type { ExportAttachmentRow, ExportFormat, ResolvedExportPlan } from '../../../preload/api-contract'
import type { ExportRequest, ExportSubset } from '../../../core/export-plan'

export interface ExportMenuProps {
  totalCount?: number
  /** Opens Settings ▸ Scope, for the preview's "set a scope first". */
  onOpenScopeSettings?: () => void
}

/** Whether the plan was resolved against a web scope at all. */
function planScopeSet(plan: { scopeSnapshot?: { targets?: string[]; excludeTargets?: string[] } }): boolean {
  return (plan.scopeSnapshot?.targets ?? []).length > 0 || (plan.scopeSnapshot?.excludeTargets ?? []).length > 0
}

/** What the preview says about scope where it is easy to assume wrongly: an
 *  empty scope is not "everything verified in scope". Module scope on purpose
 *  — declared inside ExportMenu it would remount on every render. */
function ScopeNotes({ scopeSet, failedScopeFile, onSetScope, t }: {
  scopeSet: boolean
  failedScopeFile: string | null
  onSetScope?: () => void
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  return (
    <div className="px-3 pt-2 space-y-1 text-xs">
      {failedScopeFile && (
        <p data-testid="export-scope-file-unknown" className="break-words text-redlog-warn">
          {t('export.scopeFileUnknown', { path: failedScopeFile })}
        </p>
      )}
      {!scopeSet && !failedScopeFile && (
        <div data-testid="export-scope-unset" className="text-redlog-warn space-y-1">
          <p>{t('export.scopeUnset')}</p>
          {onSetScope && (
            <button type="button" data-testid="export-set-scope" onClick={onSetScope} className="underline hover:text-redlog-warn">
              {t('export.scopeSetFirst')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

interface ExportDraft {
  format: ExportFormat
  range: 'current' | 'all'
  scrubPii: boolean
  includeOutOfScope: boolean
  excludeAttachments: string[]
  includeAttachments: string[]
  /** Question groups the operator split by terminal (FR-026). */
  splitGroups: string[]
}

interface PendingExport {
  label: string
  request: ExportRequest
  /** How the question groups are put; not part of the request, which the
   *  manifest carries. */
  splitGroups: string[]
}

function fmtBytes(n: number | null): string {
  if (n === null) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** Every file the bundle would carry, one row each, with a switch (#222).
 *
 *  The counts above say how many; this says which. A terminal recording spans
 *  every command typed in it and RedLog never trims it, so a cast tied to
 *  several targets — or to none — is labelled as such and not presented as
 *  scope-clean. Leaving a row out re-resolves the plan: the exclusion is part
 *  of the request the fingerprint covers. */
function AttachmentList({ rows, onToggle, busy, t }: {
  rows: ExportAttachmentRow[]
  onToggle: (id: string) => void
  busy: boolean
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element | null {
  if (rows.length === 0) return null
  return (
    <div data-testid="export-attachments" className="px-3 py-1 border-t border-redlog-border mt-1 text-xs">
      <p className="text-redlog-text-dim mb-1">{t('export.attachments.title')}</p>
      {rows.some(a => a.status === 'included') && <p className="text-redlog-text-faint mb-1">{t('export.attachments.rawBoundary')}</p>}
      <ul className="max-h-48 overflow-auto space-y-0.5">
        {rows.map((a) => {
          const selectable = a.status === 'included' || a.status === 'excluded-by-operator' || a.status === 'excluded-by-policy'
          const name = a.id.split('/').slice(1).join('/')
          const where = a.attribution === 'unattributed'
            ? t('export.attachments.unattributed')
            : a.attribution === 'cross-target'
              ? t('export.attachments.crossTarget', { targets: a.targets.join(', ') })
              : a.targets[0]
          const detail = [
            where,
            ...(a.source ? [a.source] : []),
            fmtBytes(a.bytes),
            ...(a.status !== 'included' ? [t(`export.attachments.status.${a.status}`, { count: a.withheldRows ?? 0 })] : [])
          ].join(', ')
          return (
            <li key={a.id} data-testid={`export-attachment-${a.id}`} data-status={a.status} className="flex items-start gap-2 min-h-8 py-1">
              <input
                type="checkbox"
                aria-label={a.id}
                checked={a.status === 'included'}
                disabled={busy || !selectable}
                onChange={() => onToggle(a.id)}
                className="mt-0.5 w-4 h-4 shrink-0 accent-red-600"
              />
              <span className="flex-1 min-w-0">
                <span className="block truncate font-mono text-redlog-text" title={a.id}>
                  {t(`export.attachments.kind.${a.kind}`)}, {name}
                </span>
                {a.unredactable && <span className="block text-redlog-warn">{t('export.attachments.unredactable')}</span>}
                <span
                  title={detail}
                  className={`block truncate ${a.kind === 'cast' && a.attribution !== 'target' ? 'text-redlog-warn' : 'text-redlog-text-faint'}`}
                >
                  {detail}
                </span>
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// Keep helpers at module scope so editing a policy does not remount controls.
function PreviewRow({ label, value, warn, always, testId }: {
  label: string; value: number; warn?: boolean; always?: boolean; testId?: string
}): JSX.Element | null {
  if (value === 0 && !always) return null
  return (
    <div className="flex justify-between text-xs px-3 py-0.5">
      <span className={warn ? 'text-redlog-warn' : 'text-redlog-text-dim'}>{label}</span>
      <span data-testid={testId} className={`font-mono tabular-nums ${warn ? 'text-redlog-warn' : 'text-redlog-text'}`}>{value}</span>
    </div>
  )
}

/** What a capture gap's reason means, in the words the Timeline uses for it.
 *  A reason this does not know is shown as recorded rather than hidden. */
function captureGapReason(t: (key: string, params?: Record<string, string>) => string, reason: string): string {
  switch (reason) {
    case 'queue-full': return t('export.preview.captureGapQueueFull')
    case 'project-switched': return t('export.preview.captureGapProjectSwitched')
    case 'delivery-unconfirmed': return t('export.preview.captureGapDeliveryUnconfirmed')
    case 'gap-unsaved': return t('export.preview.captureGapUnsaved')
    case 'proxy-stopped': return t('export.preview.captureGapProxyStopped')
    case 'delivery-interrupted': return t('export.preview.captureGapDeliveryInterrupted')
    case 'source-unreadable': return t('export.preview.captureGapSourceUnreadable')
    case 'source-unverified': return t('export.preview.captureGapSourceUnverified')
    case 'unspecified': return t('export.preview.captureGapAiPaused')
    case 'source-failed': return t('export.preview.captureGapSourceFailed')
    case 'source-unavailable': return t('export.preview.captureGapSourceUnavailable')
    default: return reason
  }
}

/** A warned row whose value is a sentence, for what one number cannot say. */
function PreviewText({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="flex justify-between gap-3 text-xs px-3 py-0.5 text-redlog-warn">
      <span>{label}</span>
      <span className="text-right">{value}</span>
    </div>
  )
}

/** One of the two things the 自用 / 交付 pair was standing in for. A mode named
 *  after an audience made the operator translate "who is this for" into "what
 *  comes out" every time — and it translated badly: its tooltip promised
 *  masked metadata, scrubbed PII and excluded infrastructure while the flag
 *  set exactly one of the three. */
function Toggle({ on, setOn, label, warn, disabled, inputRef }: {
  on: boolean; setOn: (v: boolean) => void; label: string; warn?: boolean; disabled?: boolean
  inputRef?: React.Ref<HTMLInputElement>
}): JSX.Element {
  return (
    <label className="flex items-start gap-2 px-3 min-h-8 py-1.5 text-xs cursor-pointer">
      <input
        type="checkbox"
        ref={inputRef}
        checked={on}
        disabled={disabled}
        onChange={(e) => setOn(e.target.checked)}
        className="mt-0.5 w-4 h-4 shrink-0 accent-red-600"
      />
      <span className={`min-w-0 flex-1 ${warn ? 'text-redlog-warn' : 'text-redlog-text-dim'}`}>{label}</span>
    </label>
  )
}

function RedactionSection({ preview, expanded, onToggle, piiScrubbing, scrubPii, onScrubPii, inputRef, busy, t }: {
  preview: NonNullable<ResolvedExportPlan['redactionPreview']>
  expanded: boolean
  onToggle: () => void
  /** Whether the format can scrub operator information. A bundle cannot: the
   *  host name is a column its rows' hashes cover. */
  piiScrubbing: boolean
  scrubPii: boolean
  onScrubPii: (value: boolean) => void
  inputRef: React.Ref<HTMLInputElement>
  busy: boolean
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  const contentId = useId()
  const remaining = preview.fields - preview.entries.length
  return (
    <section className="px-3 py-1 text-xs">
      <Button type="button" size="compact" level="quiet" aria-expanded={expanded} aria-controls={contentId}
        data-testid="export-redaction-summary" onClick={onToggle}>
        {t('export.redaction.summary', { count: preview.fields })}
      </Button>
      <div id={contentId} hidden={!expanded}>
        {piiScrubbing && <Toggle on={scrubPii} setOn={onScrubPii} label={t('export.redaction.scrubOperator')} disabled={busy} inputRef={inputRef} />}
        <p className="py-1 text-redlog-text-dim">{t('export.redaction.lootCoverage')}</p>
        {preview.entries.length > 0 && (
          <ul className="max-h-48 overflow-auto space-y-1 text-redlog-text-dim" aria-label={t('export.redaction.entries')}>
            {preview.entries.map(({ source, at, field, rules }, i) => (
              <li key={i} className="break-words">
                {t(`export.redaction.source.${source}`)}, {formatDateTime(at, { seconds: true })}, {t(`export.redaction.field.${field}`)}, {rules.join(', ')}
              </li>
            ))}
          </ul>
        )}
        {remaining > 0 && <p className="mt-1 text-redlog-text-dim">{t('export.redaction.remaining', { count: remaining })}</p>}
      </div>
    </section>
  )
}

/** FR-036: what this export held back, by reason. Only reasons with a row in
 *  them are named; nothing withheld means no line. Out-of-scope rows the
 *  operator ticked "include this time" for were delivered, so they are not
 *  counted here. */
function withheldLine(
  counts: Pick<ResolvedExportPlan['counts'], 'operatorExcluded' | 'outOfScope' | 'includedOutOfScope' | 'unanswered' | 'cleared'>,
  t: (key: string, vars?: Record<string, string | number>) => string
): string | null {
  const reasons: Array<[string, number]> = [
    ['operatorExcluded', counts.operatorExcluded],
    ['outOfScope', counts.outOfScope - counts.includedOutOfScope],
    ['unanswered', counts.unanswered],
    ['cleared', counts.cleared]
  ]
  const named = reasons.filter(([, n]) => n > 0)
  if (named.length === 0) return null
  return t('export.withheld', {
    count: named.reduce((sum, [, n]) => sum + n, 0),
    reasons: named.map(([key, n]) => `${t(`export.inclusion.${key}`)} ${n}`).join(t('export.withheld.separator'))
  })
}

type PlanQuestion = ResolvedExportPlan['questions'][number]
type Translate = (key: string, vars?: Record<string, string | number>) => string

/** A group's key as the operator reads it: the program, the host, the file
 *  kind or the action as it is, an AI session by its first eight characters.
 *  A split group (`<key>@<session>`) says which terminal after the label. */
function questionLabel(key: string, split: readonly string[], t: Translate): { label: string; session: string | null } {
  const base = split.find((s) => key.startsWith(`${s}@`)) ?? null
  const own = base ?? key
  const value = own.slice(own.indexOf(':') + 1)
  return {
    label: own.startsWith('ai:') ? t('export.questions.aiSession', { id: value.slice(0, 8) }) : value,
    session: base === null ? null : key.slice(base.length + 1, base.length + 9)
  }
}

/** One line per group of rows nobody has answered for (FR-026). Module scope so
 *  the buttons keep focus across re-resolves. */
function QuestionList({ questions, split, onAnswer, onSplit, disabled, t }: {
  questions: PlanQuestion[]
  split: readonly string[]
  onAnswer: (key: string, decision: 'deliver' | 'withhold', always?: 'project' | 'machine') => void
  onSplit: (key: string) => void
  disabled: boolean
  t: Translate
}): JSX.Element {
  const [always, setAlways] = useState<Partial<Record<string, 'project' | 'machine'>>>({})
  return (
    <ul data-testid="export-questions" className="px-3 py-0.5">
      {questions.map((q) => {
        const { label, session } = questionLabel(q.key, split, t)
        const level = q.rulePattern ? always[q.key] : undefined
        const detail = q.conflict ? [q.conflict.ruleLabel, ...q.conflict.scopeEntries].join(', ') : label
        return (
          <li key={q.key} data-testid="export-question" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs py-0.5">
            <span className="min-w-0 flex-1 truncate text-redlog-text-dim" title={q.conflict ? detail : q.key}>
              {detail}
              {session !== null && <span className="ml-1.5 font-mono text-redlog-text-faint">{session}</span>}
              {q.sessions === 1 && q.hint !== null && <span className="ml-1.5 text-redlog-text-faint">{q.hint}</span>}
            </span>
            <span className="font-mono tabular-nums text-redlog-text">{q.count}</span>
            {q.sessions > 1 && (
              <span className="flex items-center gap-1.5 text-redlog-text-faint">
                {t('export.questions.sessions', { count: q.sessions })}
                <Button size="compact" level="quiet" type="button" data-testid="export-question-split" disabled={disabled} onClick={() => onSplit(q.key)}>
                  {t('export.questions.split')}
                </Button>
              </span>
            )}
            {q.rulePattern && (
              <label className="flex items-center gap-1" title={q.rulePattern}>
                <input type="checkbox" checked={level !== undefined} disabled={disabled}
                  onChange={e => setAlways(previous => ({ ...previous, [q.key]: e.target.checked ? 'project' : undefined }))} />
                {t('export.questions.always')}
              </label>
            )}
            {level !== undefined && (
              <select aria-label={t('export.questions.ruleScope')} disabled={disabled}
                value={level} className="bg-redlog-surface text-redlog-text"
                onChange={e => setAlways(previous => ({ ...previous, [q.key]: e.target.value === 'machine' ? 'machine' : 'project' }))}>
                <option value="project">{t('export.questions.ruleProject')}</option>
                <option value="machine">{t('export.questions.ruleMachine')}</option>
              </select>
            )}
            <Button size="compact" level="quiet" type="button" data-testid="export-question-deliver" disabled={disabled} onClick={() => onAnswer(q.key, 'deliver', level && 'project')}>
              {t('export.questions.deliver')}
            </Button>
            <Button size="compact" level="quiet" type="button" data-testid="export-question-withhold" disabled={disabled} onClick={() => onAnswer(q.key, 'withhold', level)}>
              {t('export.questions.withhold')}
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

/** The rest of FR-031's numbers: rows that leave as expected. They ask nothing
 *  of the operator, so they are in the details. */
function InclusionBreakdown({ counts, t }: { counts: ResolvedExportPlan['counts']; t: Translate }): JSX.Element {
  return <>
    <PreviewRow label={t('export.preview.total')} value={counts.examined} />
    <PreviewRow label={t('export.inclusion.inScope')} value={counts.inScope} always testId="export-inclusion-inScope" />
    <PreviewRow label={t('export.inclusion.localInScope')} value={counts.localInScope ?? 0} testId="export-inclusion-localInScope" />
    <PreviewRow label={t('export.inclusion.byDecision')} value={counts.deliveredByDecision} testId="export-inclusion-byDecision" />
    {/* Of the excluded rows, the periodic screenshots nobody picked (owner ruling 2026-12-25 §3). */}
    <PreviewRow label={t('export.inclusion.automatic')} value={counts.automaticScreenshots ?? 0} testId="export-inclusion-automatic" />
  </>
}

/** The inclusion section (FR-031): how many rows leave, every row that does
 *  not or that nobody has answered for, and the one choice the operator has —
 *  whether out-of-scope rows leave this time. The
 *  out-of-scope row and its checkbox stay after ticking; the number does not
 *  change (S19). Module scope so the checkbox keeps focus across re-resolves. */
function InclusionSection({ counts, questions, split, questionsOpen, answerError, onToggleQuestions, onAnswer, onSplit,
  includeOutOfScope, onIncludeOutOfScope, disabled, t }: {
  counts: ResolvedExportPlan['counts']
  questions: PlanQuestion[]
  split: readonly string[]
  questionsOpen: boolean
  answerError: string | null
  onToggleQuestions: () => void
  onAnswer: (key: string, decision: 'deliver' | 'withhold', always?: 'project' | 'machine') => void
  onSplit: (key: string) => void
  includeOutOfScope: boolean
  onIncludeOutOfScope: (v: boolean) => void
  disabled: boolean
  t: Translate
}): JSX.Element {
  return (
    <div data-testid="export-inclusion">
      <PreviewRow label={t('export.preview.included')} value={counts.included} always testId="export-preview-included" />
      {counts.outOfScope > 0 && (
        <div className="flex items-center justify-between gap-3 text-xs px-3 py-0.5">
          <span className="text-redlog-warn">{t('export.inclusion.outOfScope')}</span>
          <span className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-redlog-text-dim cursor-pointer">
              <input
                type="checkbox"
                data-testid="export-include-out-of-scope"
                checked={includeOutOfScope}
                disabled={disabled}
                onChange={(e) => onIncludeOutOfScope(e.target.checked)}
                className="w-4 h-4 shrink-0 accent-red-600"
              />
              {t('export.inclusion.includeThisTime')}
            </label>
            <span data-testid="export-inclusion-outOfScope" className="font-mono tabular-nums text-redlog-warn">{counts.outOfScope}</span>
          </span>
        </div>
      )}
      {counts.unanswered > 0 ? (
        <>
          <Button size="compact" level="quiet" type="button" data-testid="export-unanswered" aria-expanded={questionsOpen} onClick={onToggleQuestions}
            className="w-full !justify-between !border-transparent !px-3 !py-0.5 !font-normal">
            <span className="inline-flex items-center gap-1.5 text-redlog-warn">
              {t('export.inclusion.unanswered')}
              <CaretDown size={14} aria-hidden className={questionsOpen ? 'rotate-180' : ''} />
            </span>
            <span data-testid="export-inclusion-unanswered" className="font-mono tabular-nums text-redlog-warn">{counts.unanswered}</span>
          </Button>
          {questionsOpen && (
            <>
              <QuestionList questions={questions} split={split} onAnswer={onAnswer} onSplit={onSplit} disabled={disabled} t={t} />
              {answerError !== null && (
                <p data-testid="export-answer-error" role="alert" className="px-3 py-0.5 text-xs text-redlog-danger">
                  {t('export.questions.notRecorded')} <span className="font-mono text-redlog-text-faint">{answerError}</span>
                </p>
              )}
            </>
          )}
        </>
      ) : null}
      <PreviewRow label={t('export.inclusion.operatorExcluded')} value={counts.operatorExcluded} warn testId="export-inclusion-operatorExcluded" />
      <PreviewRow label={t('export.inclusion.cleared')} value={counts.cleared} warn testId="export-inclusion-cleared" />
      <PreviewRow label={t('export.inclusion.reclassified')} value={counts.reclassified} warn testId="export-inclusion-reclassified" />
    </div>
  )
}

const FORMAT_KEY = 'redlog.export.format'

/** Codes the export IPC returns that mean something specific to the operator;
 *  anything else is shown as the raw message alone. */
const KNOWN_RUN_ERRORS: ReadonlySet<string> = new Set(['source-unavailable', 'policy-changed', 'invalid-destination', 'raw-transcripts-policy-changed', 'single-file-too-large'])

/** The view's request without its transcript reading, which only Markdown carries. */
function withoutReading(request: ExportRequest | undefined): Omit<ExportRequest, 'transcriptMode'> | undefined {
  if (!request) return undefined
  const { transcriptMode: _reading, ...rest } = request
  return rest
}

/** Markdown is offered for one AI session that says which reading it is in. */
function markdownOffered(selection: { subset: ExportSubset; request?: ExportRequest } | null): boolean {
  return selection?.subset.kind === 'session' && !!selection.request?.transcriptMode
}

export function ExportMenu({ totalCount, onOpenScopeSettings }: ExportMenuProps): JSX.Element {
  const { t, locale } = useI18n()
  const narrow = useCompactShell()
  const viewExport = useViewExport()
  const { filter } = useSharedFilter()
  const currentSubset: ExportSubset = viewExport?.request.subset ?? { kind: 'selection', projection: 'events', filter: toEventFilter(filter) }
  const [draft, setDraft] = useState<ExportDraft>(() => {
    let format: ExportFormat = 'bundle'
    try {
      const saved = localStorage.getItem(FORMAT_KEY)
      if (saved === 'json' || saved === 'ndjson' || saved === 'bundle') format = saved
    } catch { /* remembering a format is optional */ }
    return { format, range: 'all', scrubPii: false, includeOutOfScope: false, excludeAttachments: [] as string[], includeAttachments: [] as string[], splitGroups: [] as string[] }
  })
  // Freeze the declarative selection, never the currently loaded row ids.
  // Live view changes behind the dialog must not change what is reviewed.
  const selection = useRef<{ subset: ExportSubset; request?: ExportRequest; disabledReason?: string } | null>(null)
  // How a bundle is handed over, not what is in it: the plan stays the same.
  const [singleFile, setSingleFile] = useState(false)
  const [destDir, setDestDir] = useState<string | null>(null)
  const [defaultDir, setDefaultDir] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [receipt, setReceipt] = useState<{ delivery: ExportDelivery; kind: 'completed' | 'recent' } | null>(null)
  const completion = receipt?.delivery
  const [recent, setRecent] = useState<ExportDelivery | null>(null)
  const [recentError, setRecentError] = useState(false)
  const [recentLoading, setRecentLoading] = useState(false)
  const [revealError, setRevealError] = useState(false)
  const [resultWarning, setResultWarning] = useState(false)
  const recentSequence = useRef(0)
  const live = useRef(true)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<PendingExport | null>(null)
  const [resolvedPlan, setResolvedPlan] = useState<ResolvedExportPlan | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  // Kept here, above the rows a re-resolve replaces, so an answer does not fold the list.
  const [questionsOpen, setQuestionsOpen] = useState(false)
  const [answering, setAnswering] = useState(false)
  const [answerError, setAnswerError] = useState<string | null>(null)
  // A failed run keeps the dialog and its preview (UI/UX audit F12): closing
  // on failure threw away exactly what the operator had just reviewed.
  const [runError, setRunError] = useState<string | null>(null)
  const previewSequence = useRef(0)
  const [redactionExpanded, setRedactionExpanded] = useState(false)
  const redactionToggle = useRef<HTMLInputElement>(null)
  const restoreRedactionFocus = useRef(false)
  // Kept here so a re-resolve does not fold what the operator opened.
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  useLayoutEffect(() => {
    if (!resolvedPlan?.redactionPreview || previewLoading || !restoreRedactionFocus.current) return
    restoreRedactionFocus.current = false
    redactionToggle.current?.focus({ preventScroll: true })
  }, [resolvedPlan, previewLoading])
  const attachmentFocus = useRef<string | null>(null)
  const panel = useRef<HTMLDivElement | null>(null)
  useFocusTrap(panel, open)
  const formatLabel = useId()

  const loadPreview = useCallback(async (p: PendingExport) => {
    const sequence = ++previewSequence.current
    void window.redlog.data.exportDestination?.().then((dir) => { if (sequence === previewSequence.current) setDefaultDir(dir) }).catch(() => {})
    setPending(p)
    setRunError(null)
    setAnswerError(null)
    setPreviewLoading(true)
    setResolvedPlan(null)
    setPreviewError(null)
    try {
      const resolved = await window.redlog.data.resolveExportPlan(p.request, { splitGroups: p.splitGroups })
      if (!resolved.ok) throw new Error(resolved.error)
      // The plan IS the preview. This used to be reshaped into an
      // `ExportPreview` whose `hasScope`, `screenshotEvents` and `snapshot`
      // were hardcoded to false/0/zeros, and whose `inScope` was
      // `included - maskedOutOfScope` — arithmetic, not a scope
      // classification. An operator checking what they are about to hand over
      // was reading numbers RedLog had made up.
      if (sequence === previewSequence.current) setResolvedPlan(resolved.plan)
    } catch (error) {
        if (sequence === previewSequence.current) setPreviewError(String((error as Error)?.message ?? error))
    } finally {
      if (sequence === previewSequence.current) setPreviewLoading(false)
    }
  }, [])

  const requestFor = (next: typeof draft): ExportRequest => ({
    ...withoutReading(selection.current?.request),
    format: next.format,
    // Markdown is the one session in the reading the view gave (C3.3a).
    ...(next.format === 'markdown' ? { transcriptMode: selection.current?.request?.transcriptMode } : {}),
    subset: next.range === 'all' && next.format !== 'markdown' ? { kind: 'all' } : selection.current!.subset,
    // A format that cannot scrub has no control for it; the plan's Policy row
    // then says nothing was scrubbed rather than the request being refused.
    scrubPii: next.scrubPii && capabilitiesFor(next.format).piiScrubbing,
    includeOutOfScope: next.includeOutOfScope,
    excludeAttachments: next.excludeAttachments,
    includeAttachments: next.includeAttachments
  })

  const updateDraft = (next: typeof draft): void => {
    setDraft(next)
    const p = { label: t(next.range === 'all' ? 'export.all' : 'export.current'), request: requestFor(next), splitGroups: next.splitGroups }
    if (next.range === 'current' && selection.current?.disabledReason) {
      ++previewSequence.current
      setPending(p)
      setResolvedPlan(null)
      setPreviewLoading(false)
      setRunError(null)
      setPreviewError(selection.current.disabledReason)
      return
    }
    void loadPreview(p)
  }

  const loadRecent = async (): Promise<void> => {
    const mine = ++recentSequence.current
    setRecentLoading(true)
    setRecentError(false)
    try {
      const result = await window.redlog.data.recentExport()
      if (mine !== recentSequence.current || !live.current) return
      if (!result.ok) throw new Error(result.error)
      setRecent(result.delivery)
    } catch { if (mine === recentSequence.current && live.current) setRecentError(true) }
    finally { if (mine === recentSequence.current && live.current) setRecentLoading(false) }
  }

  const reveal = async (): Promise<void> => {
    if (!completion) return
    setRevealError(false)
    try { if (!await window.redlog.data.revealExport(completion.artifactPath)) setRevealError(true) }
    catch { setRevealError(true) }
  }

  // `picked` is the evidence basket's explicit pick (lib/pinBasket.ts): the
  // dialog opens on it, frozen like any selection, and plans it as main
  // delivers every subset, so a pinned row marked "do not deliver" stays out.
  const openDialog = (asked?: ExportFormat, picked?: ExportSubset): void => {
    selection.current = JSON.parse(JSON.stringify(picked ? { subset: picked } : { subset: currentSubset, request: viewExport?.request, disabledReason: viewExport?.disabledReason }))
    // A view's own button can ask for its format: the transcript's Markdown
    // button opens this dialog on Markdown, through the same preview.
    const markdown = asked === 'markdown' && markdownOffered(selection.current)
    const format = picked
      ? draft.format === 'json' || draft.format === 'ndjson' ? draft.format : 'bundle'
      : markdown ? 'markdown' : viewExport?.request.format === 'har' || viewExport?.request.format === 'timeline'
        ? viewExport.request.format : draft.format === 'har' || draft.format === 'timeline' || draft.format === 'markdown' ? 'bundle' : draft.format
    setDestDir(null)
    setReceipt(null)
    setRevealError(false)
    setResultWarning(false)
    setRedactionExpanded(false)
    setDetailsOpen(false)
    restoreRedactionFocus.current = false
    setOpen(true)
    void loadRecent()
    updateDraft({ ...draft, format, range: markdown || picked ? 'current' : 'all', excludeAttachments: [], includeAttachments: [], splitGroups: [], scrubPii: false })
  }

  // The Evidence page's Export button asks for this dialog by event, so the
  // dialog and the call that writes the file stay in this one component.
  const openRequest = useRef(openDialog)
  openRequest.current = openDialog
  const openState = useRef({ open, busy })
  openState.current = { open, busy }
  useEffect(() => {
    const onRequest = (event: Event): void => {
      if (openState.current.open || openState.current.busy) return
      const detail = (event as CustomEvent<{ format?: ExportFormat; source?: string } | null>).detail
      if (detail?.source !== PINNED_EXPORT_SOURCE) { openRequest.current(detail?.format); return }
      // An empty or unloaded basket opens nothing: there is no pick to plan.
      const picked = pickedSubset()
      if (picked) openRequest.current(undefined, picked)
    }
    window.addEventListener(OPEN_EXPORT_EVENT, onRequest)
    return () => window.removeEventListener(OPEN_EXPORT_EVENT, onRequest)
  }, [])

  const changeFormat = (format: ExportFormat): void => {
    if (format === 'json' || format === 'ndjson' || format === 'bundle') {
      try { localStorage.setItem(FORMAT_KEY, format) } catch { /* convenience only */ }
    }
    // Markdown has no whole-project form: it is the session on screen.
    updateDraft({ ...draft, format, ...(format === 'markdown' ? { range: 'current' as const } : {}) })
  }

  const toggleAttachment = (id: string): void => {
    attachmentFocus.current = id
    const excluded = new Set(draft.excludeAttachments)
    const included = new Set(draft.includeAttachments)
    const attachment = resolvedPlan?.attachments.find(a=>a.id===id)
    if(attachment?.status==='included') { excluded.add(id); included.delete(id) }
    else { excluded.delete(id); included.add(id) }
    updateDraft({ ...draft, excludeAttachments: [...excluded], includeAttachments:[...included] })
  }

  useLayoutEffect(() => {
    if (!resolvedPlan || previewLoading || !attachmentFocus.current) return
    const id = attachmentFocus.current
    attachmentFocus.current = null
    // Re-resolving replaces the attachment list. Restore its checkbox only
    // when focus fell to the body; do it before paint, once controls are
    // enabled, and never steal it from another draft control.
    if (document.activeElement === document.body) {
      const input = [...(panel.current?.querySelectorAll<HTMLInputElement>('input') ?? [])]
        .find(el => el.getAttribute('aria-label') === id)
      input?.focus()
    }
  }, [resolvedPlan, previewLoading])

  const closeAll = (): void => {
    attachmentFocus.current = null
    ++recentSequence.current
    setReceipt(null)
    ++previewSequence.current
    setPending(null)
    setResolvedPlan(null)
    setPreviewError(null)
    setRunError(null)
    setAnswerError(null)
    setQuestionsOpen(false)
    setOpen(false)
  }

  // Ignored while busy, but still this sheet's: nothing behind it closes.
  useEscapeLayer(2, open, () => { if (!busy) closeAll() })
  useEffect(() => { live.current = true; return () => { live.current = false; ++previewSequence.current; ++recentSequence.current } }, [])

  const confirmExport = async (): Promise<void> => {
    if (!pending) return
    setBusy(true)
    setRunError(null)
    try {
      if (!resolvedPlan) throw new Error('export plan unavailable')
      const result = await window.redlog.data.executeExportPlan({ planId: resolvedPlan.id, ...(destDir ? { destDir } : {}), ...(singleFile && resolvedPlan.request.format === 'bundle' ? { singleFile } : {}) })
      if (!result.ok) throw new Error(result.error)
      const path = result.artifactPath
      if (!path) throw new Error(t('toast.exportFailedWhy'))
      if (!live.current) return
      ++previewSequence.current
      setPending(null)
      setResolvedPlan(null)
      ++recentSequence.current
      setRecentLoading(false)
      const delivery = { ...result.delivery, counts: result.counts }
      setReceipt({ delivery, kind: 'completed' })
      setRecent(delivery)
      setRevealError(false)
      setResultWarning(result.warnings.includes('recent-export-not-saved'))
      window.dispatchEvent(new Event(EXPORT_DONE_EVENT))
    } catch (e) {
      if (!live.current) return
      // Stay open with the preview. A plan is single-use, so resolve it again
      // for the retry: the operator retries the same request, not a stale id.
      setRunError(String((e as Error)?.message ?? e))
      toast(t('export.failed', { label: pending.label }), {
        type: 'error',
        why: t('toast.exportFailedWhy'),
        detail: String((e as Error)?.message ?? e)
      })
    } finally {
      if (live.current) setBusy(false)
    }
  }

  // An answer writes a mark, which makes this plan stale: resolve a new one
  // with the same draft (FR-035). A refusal is not an export failure: it says
  // under the list that nothing was recorded, and resolves again, because the
  // groups shown may be out of date.
  const answerQuestion = async (key: string, decision: 'deliver' | 'withhold', always?: 'project' | 'machine'): Promise<void> => {
    if (!pending || !resolvedPlan) return
    setAnswering(true)
    setAnswerError(null)
    let refused: string | null = null
    try {
      const result = await window.redlog.delivery.answer({ planId: resolvedPlan.id, key, decision, ...(always !== undefined && { always }) })
      if (!result.ok) refused = result.error
    } catch (e) {
      refused = String((e as Error)?.message ?? e)
    }
    try {
      if (!live.current) return
      await loadPreview(pending)
      if (live.current) setAnswerError(refused)
    } finally {
      if (live.current) setAnswering(false)
    }
  }

  const changeDestination = async (): Promise<void> => {
    const dir = await window.redlog.data.pickExportDir().catch(() => null)
    if (dir) setDestDir(dir)
  }

  const retryRun = async (): Promise<void> => {
    if (!pending) return
    // A destination main refused is not tried again; the default is.
    if (runError === 'invalid-destination') setDestDir(null)
    await loadPreview(pending)
  }

  const viewFormat = selection.current?.request?.format
  // HAR is planned for any selection (the exchanges among it) or the whole
  // project; an activity or a session it cannot carry. The Timeline format is
  // the visible slice, so it stays with the Timeline.
  const operation = selection.current?.subset.kind === 'activity' || selection.current?.subset.kind === 'session' || selection.current?.subset.kind === 'picked'
  // Two tiers (#138 S5): what is handed over is a button in plain sight; the
  // raw dumps sit behind one select.
  const formats: ExportFormat[] = ['bundle', ...(viewFormat === 'har' || !operation ? ['har' as const] : [])]
  const otherFormats: ExportFormat[] = ['json', 'ndjson', ...(viewFormat === 'timeline' ? ['timeline' as const] : []),
    ...(markdownOffered(selection.current) ? ['markdown' as const] : [])]
  const otherFormat = otherFormats.includes(draft.format) ? draft.format : ''
  const withheld = completion?.counts ? withheldLine(completion.counts, t) : null
  const capability = capabilitiesFor(draft.format)
  const failedScopeFile = resolvedPlan?.scopeFileState === 'unreadable' || resolvedPlan?.scopeFileState === 'invalid'
    ? resolvedPlan.scopeFile
    : null

  // Part of the project: which part is said beside the numbers. The whole
  // project is what the range already says, so it is only in the details.
  const partial = !!resolvedPlan && resolvedPlan.request.subset.kind !== 'all'
  const selectionRow = resolvedPlan && (
    <div className="flex justify-between gap-3">
      <span className="text-redlog-text-dim shrink-0">{t('export.preview.subset')}</span>
      {/* The actual boundary, not just "bounded": an
          operator checking a delivery needs the dates and
          the target they are about to hand over. */}
      {/* min-w-0: a flex item will not shrink below its
          content's intrinsic minimum, so without this the
          joined condition line pushes the dialog wider than
          the window instead of wrapping. English only —
          CJK breaks anywhere and hid this in zh-TW. */}
      <span data-testid="export-preview-subset" className="min-w-0 text-right text-redlog-text">
        {resolvedPlan.request.subset.kind === 'all'
          ? t('export.preview.subsetAll')
          : resolvedPlan.request.subset.kind === 'selection'
            ? <span className="break-words">{t('export.current')}<br />{selectionConditions(resolvedPlan.request.subset, t).join(', ')}</span>
            : resolvedPlan.request.subset.kind === 'activity' || resolvedPlan.request.subset.kind === 'session' || resolvedPlan.request.subset.kind === 'picked' || resolvedPlan.request.subset.kind === 'cleanup'
              ? subsetSummary(resolvedPlan.request.subset,t)
            : <>
              {formatDateTime(resolvedPlan.request.subset.since, { seconds: true })}
              {' → '}
              {formatDateTime(resolvedPlan.request.subset.before, { seconds: true })}
              {resolvedPlan.request.subset.targetId
                && <><br />{t('export.preview.subsetTarget', { target: resolvedPlan.request.subset.targetId })}</>}
            </>}
      </span>
    </div>
  )

  return (
    <div className="relative">
      {/* Narrow, the word and the chevron go and the icon stays (#298): the
          name is already the button's aria-label, and the strip has to keep
          room for the project's own name and the Mark button. */}
      <button
        onClick={() => { if (open) closeAll(); else openDialog() }}
        disabled={busy}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="titlebar-export"
        aria-label={t('export.title')}
        title={narrow ? t('export.title') : undefined}
        className={`${narrow ? TITLEBAR_ICON : TITLEBAR_CONTROL} border-redlog-border bg-redlog-elevated text-redlog-text-dim hover:text-redlog-text hover:bg-redlog-elevated-hover`}
      >
        <DownloadSimple size={13} aria-hidden />
        {!narrow && t('export.title')}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-[90] bg-black/60" onClick={() => { if (!busy) closeAll() }} />
          <div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label={t('export.title')}
            data-testid="export-dialog"
            className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[91] w-[min(560px,92vw)] max-h-[82vh] flex flex-col overflow-hidden whitespace-normal break-words bg-redlog-surface border border-redlog-border rounded-xl shadow-2xl"
          >
            <div className="shrink-0 flex items-center justify-between px-3 py-2 border-b border-redlog-border">
              <h2 className="text-sm text-redlog-text">{t(receipt?.kind === 'completed' ? 'export.completedTitle' : receipt ? 'export.recent' : 'export.title')}</h2>
              {!completion && recent && <Button size="compact" level="quiet" data-testid="export-recent" disabled={busy || recentLoading || recentError} onClick={() => { setReceipt({ delivery: recent, kind: 'recent' }); setRevealError(false); setResultWarning(false) }}>{t('export.recent')}</Button>}
              <button type="button" onClick={closeAll} disabled={busy} aria-label={t('common.close')} className="p-1 text-redlog-text-dim hover:text-redlog-text disabled:opacity-40"><X size={16} /></button>
            </div>
            <div className="min-h-0 overflow-y-auto">
            {completion ? (
              <div data-testid="export-completed" className="p-3 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-3 text-redlog-text-dim"><span>{completion.format.toUpperCase()}</span><time>{formatDateTime(completion.completedAt, { seconds: true })}</time></div>
                <code className="block break-all text-redlog-text">{completion.artifactPath}</code>
                {completion.counts && <div data-testid="export-completed-counts">
                  <PreviewRow label={t('export.preview.included')} value={completion.counts.included} testId="export-completed-included" />
                  {withheld && (
                    <div
                      data-testid="export-completed-withheld"
                      data-out-of-scope={completion.counts.outOfScope - completion.counts.includedOutOfScope}
                      data-unanswered={completion.counts.unanswered}
                      data-operator-excluded={completion.counts.operatorExcluded}
                      className="px-3 py-0.5 text-redlog-warn"
                    >{withheld}</div>
                  )}
                  {completion.counts.exchanges !== undefined && <div className="px-3">{t('export.exchanges', { count: completion.counts.exchanges })}</div>}
                  {(completion.counts.attachmentsIncluded ?? 0) > 0 && <PreviewRow label={t('export.preview.attachments')} value={completion.counts.attachmentsIncluded} />}
                </div>}
                {completion.availability !== 'available' && <p role="alert" className="text-redlog-warn">{t(completion.availability === 'missing' ? 'export.artifactMissing' : 'export.artifactUnavailable')}</p>}
                {resultWarning && <p role="alert" className="text-redlog-warn">{t('export.recentNotSaved')}</p>}
                {revealError && <p role="alert" data-testid="export-reveal-error" className="text-redlog-danger">{t('artifacts.revealFailed')}</p>}
              </div>
            ) : <>
            {recentError && <div role="alert" className="px-3 pt-2 text-xs text-redlog-warn"><span>{t('export.recentFailed')}</span> <Button size="compact" level="quiet" onClick={() => void loadRecent()}>{t('common.retry')}</Button></div>}
            <div className="px-3 pt-3 pb-2 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="min-w-0 text-redlog-text-dim">
                {t('export.rangeLabel')}
                <select aria-label={t('export.rangeLabel')} value={draft.range} disabled={busy || draft.format === 'markdown'} onChange={e => updateDraft({ ...draft, range: e.target.value as 'current' | 'all' })} className="mt-1 block w-full bg-redlog-elevated border border-redlog-border rounded px-2 py-1.5 text-redlog-text">
                  <option value="current">{selection.current?.subset.kind === 'picked' ? subsetSummary(selection.current.subset, t) : t('export.current')}</option>
                  <option value="all">{t('export.range.all')}</option>
                </select>
              </label>
              <div role="group" aria-labelledby={formatLabel} className="min-w-0 sm:col-span-2 text-redlog-text-dim">
                <span id={formatLabel}>{t('export.currentFormat')}</span>
                <div className="mt-1 flex flex-wrap items-stretch gap-1.5">
                  {formats.map(format => (
                    <Button key={format} type="button" size="compact" level="quiet" data-testid={`export-format-${format}`}
                      aria-pressed={draft.format === format} disabled={busy} onClick={() => changeFormat(format)}>
                      {format === 'bundle' ? t('export.bundle') : format.toUpperCase()}
                    </Button>
                  ))}
                  <select aria-label={t('export.otherFormats')} value={otherFormat} disabled={busy} onChange={e => changeFormat(e.target.value as ExportFormat)}
                    className={`min-w-0 bg-redlog-elevated border rounded px-2 py-1.5 ${otherFormat ? 'border-redlog-text-dim text-redlog-text' : 'border-redlog-border text-redlog-text-dim'}`}>
                    <option value="" disabled hidden>{t('export.otherFormats')}</option>
                    {otherFormats.map(format => <option key={format} value={format}>{format.toUpperCase()}</option>)}
                  </select>
                </div>
              </div>
            </div>
            {/* What "current" covers is said once, in the preview's Selection
                row. This line is only for leaving a filter the operator set. */}
            {draft.range === 'all' && subsetNarrows(selection.current!.subset)
              && <p data-testid="export-range-current" className="px-3 pb-1 text-xs text-redlog-text-dim">{t('export.range.allHint')}</p>}
            <p className="px-3 pb-2 text-xs text-redlog-text-faint">{t(`export.formatHelp.${draft.format}`)}</p>
            {draft.format === 'bundle' && <Toggle on={singleFile} setOn={setSingleFile} label={t('export.singleFile')} disabled={busy} />}
            {totalCount === 0 && <p className="px-3 pb-2 text-xs text-redlog-text-faint">{t('export.empty')}</p>}
            {capability.piiScrubbing && resolvedPlan && !resolvedPlan.redactionPreview && <Toggle on={draft.scrubPii} setOn={scrubPii => updateDraft({ ...draft, scrubPii })} label={t('export.scrubPii')} disabled={busy} />}
            <div className="border-t border-redlog-border mt-2 pt-2" aria-busy={previewLoading}>
                {previewLoading ? (
                  <p role="status" className="px-3 py-3 text-xs text-redlog-text-faint text-center">{t('export.preview.loading')}</p>
                ) : resolvedPlan ? (
                  <div className="py-1">
                    {/* What leaves, then everything that needs a look: rows
                        held back or unanswered, files that cannot be masked,
                        gaps in the capture. A warning is never in the details. */}
                    <InclusionSection
                      counts={resolvedPlan.counts}
                      questions={resolvedPlan.questions ?? []}
                      split={draft.splitGroups}
                      questionsOpen={questionsOpen}
                      answerError={answerError}
                      onToggleQuestions={() => setQuestionsOpen(open => !open)}
                      onAnswer={(key, decision, always) => void answerQuestion(key, decision, always)}
                      onSplit={key => updateDraft({ ...draft, splitGroups: [...draft.splitGroups, key] })}
                      includeOutOfScope={draft.includeOutOfScope}
                      onIncludeOutOfScope={includeOutOfScope => updateDraft({ ...draft, includeOutOfScope })}
                      disabled={busy || previewLoading || answering}
                      t={t}
                    />
                    {resolvedPlan.counts.exchanges !== undefined && <p className="px-3 text-xs">{t('export.exchanges', { count: resolvedPlan.counts.exchanges })}</p>}
                    {resolvedPlan.redactionPreview ? (
                      <RedactionSection preview={resolvedPlan.redactionPreview} expanded={redactionExpanded}
                        onToggle={() => setRedactionExpanded(expanded => !expanded)} piiScrubbing={capability.piiScrubbing} scrubPii={draft.scrubPii}
                        onScrubPii={scrubPii => {
                          restoreRedactionFocus.current = true
                          updateDraft({ ...draft, scrubPii })
                        }}
                        inputRef={redactionToggle} busy={busy || previewLoading} t={t} />
                    ) : (
                      <PreviewRow label={t('export.preview.sanitized')} value={resolvedPlan.counts.redacted} />
                    )}
                    {resolvedPlan.capabilities.attachments && <>
                      <PreviewRow label={t('export.preview.attachments')} value={resolvedPlan.counts.attachmentsIncluded} />
                      <PreviewRow label={t('export.preview.attachmentsUnredactable')} warn testId="export-unredactable"
                        value={(resolvedPlan.attachments ?? []).filter(a => a.status === 'included' && a.unredactable).length} />
                      {/* A recording is never trimmed to a target, so one that
                          covers several takes the others along. */}
                      <PreviewRow label={t('export.preview.attachmentsCrossTarget')} warn testId="export-cross-target"
                        value={(resolvedPlan.attachments ?? []).filter(a => a.status === 'included' && a.attribution === 'cross-target').length} />
                      <PreviewRow label={t('export.preview.attachmentsMissing')} value={resolvedPlan.counts.attachmentsMissing} warn />
                      <PreviewRow label={t('export.preview.attachmentsUnattributed')} value={resolvedPlan.counts.attachmentsUnattributed} warn />
                    </>}
                    {partial && <div className="px-3 py-0.5 text-xs">{selectionRow}</div>}
                    {/* Every row below is a number the resolver measured.
                        `inScope` used to be `included - maskedOutOfScope`,
                        which is not a scope classification, and `screenshots`
                        was hardcoded 0 - both are gone rather than guessed. */}
                    <ScopeNotes
                      scopeSet={planScopeSet(resolvedPlan)}
                      failedScopeFile={failedScopeFile}
                      onSetScope={onOpenScopeSettings && !busy ? () => { closeAll(); onOpenScopeSettings() } : undefined}
                      t={t}
                    />
                    {partial && <p data-testid="export-projection-notice" className="px-3 py-2 text-xs text-redlog-warn">{t('export.projectionNotice')}</p>}
                    <PreviewRow label={t('export.preview.unsupportedAttachments')} value={resolvedPlan.counts.unsupported} warn />
                    <PreviewRow label={t('export.preview.truncatedOutputs')} value={resolvedPlan.counts.truncatedOutputs ?? 0} warn />
                    <PreviewRow label={t('export.preview.pauseWindows')} value={resolvedPlan.counts.pauseWindows ?? 0} warn />
                    {(resolvedPlan.counts.captureGaps ?? []).map(gap => (
                      <PreviewText key={gap.reason} label={t('export.preview.captureGaps', { reason: captureGapReason(t, gap.reason) })} value={[
                        t('export.preview.captureGapsCount', { count: String(gap.gaps) }),
                        ...(gap.skippedUnits > 0 ? [t('export.preview.captureGapsSkipped', { count: String(gap.skippedUnits) })] : []),
                        ...(gap.unknownAmount > 0 ? [t('export.preview.captureGapsUnknown', { count: String(gap.unknownAmount) })] : [])
                      ].join(', ')} />
                    ))}
                    {(resolvedPlan.counts.interruptedRecordings ?? 0) > 0 && <PreviewRow label={t('export.preview.interruptedRecordings')} value={resolvedPlan.counts.interruptedRecordings!} warn />}
                    {(resolvedPlan.counts.interruptedCommands ?? 0) > 0 && <PreviewRow label={t('export.preview.interruptedCommands')} value={resolvedPlan.counts.interruptedCommands!} warn />}
                    {(resolvedPlan.counts.partialHttpFlows ?? 0) > 0 && <PreviewRow label={t('export.preview.partialHttpFlows')} value={resolvedPlan.counts.partialHttpFlows!} warn />}
                    {(resolvedPlan.counts.partialHttpFlowsOutside ?? 0) > 0 && <PreviewRow label={t('export.preview.partialHttpFlowsOutside')} value={resolvedPlan.counts.partialHttpFlowsOutside!} warn />}
                    {runError && (
                      <div data-testid="export-run-error" role="alert" className="mx-3 mt-2 rounded border border-redlog-danger/40 bg-redlog-danger/12 px-3 py-2 text-xs text-redlog-text">
                        <div>{t('export.runFailed')}</div>
                        {KNOWN_RUN_ERRORS.has(runError) && <div data-testid="export-run-error-meaning" className="mt-1">{t(`export.error.${runError}`)}</div>}
                        <div className="mt-1 break-all font-mono text-redlog-text-faint">{runError}</div>
                        <button type="button" onClick={() => void retryRun()} className="mt-2 text-redlog-danger underline hover:text-redlog-text">
                          {t('export.retryResolve')}
                        </button>
                      </div>
                    )}
                    <div className="mt-1 px-3 pt-2 border-t border-redlog-border">
                      <Button type="button" size="compact" level="quiet" data-testid="export-details-toggle"
                        aria-expanded={detailsOpen} aria-controls={detailsId} onClick={() => setDetailsOpen(open => !open)}>
                        {t('export.details')}
                        <CaretDown size={14} aria-hidden className={detailsOpen ? 'rotate-180' : ''} />
                      </Button>
                    </div>
                    <div id={detailsId} data-testid="export-details" hidden={!detailsOpen} className="pt-2">
                      <div className="px-3 pb-2 mb-1 border-b border-redlog-border text-xs space-y-1">
                        {!partial && selectionRow}
                        {(resolvedPlan.request.scopeOnly || (resolvedPlan.request.scrubPii && !resolvedPlan.redactionPreview)) && (
                          <div className="flex justify-between gap-3">
                            <span className="text-redlog-text-dim shrink-0">{t('export.preview.policy')}</span>
                            <span data-testid="export-preview-policy" className="text-right text-redlog-text">
                              {[
                                ...(resolvedPlan.request.scopeOnly ? [t('export.preview.policyScopeOnly')] : []),
                                ...(resolvedPlan.request.scrubPii && !resolvedPlan.redactionPreview ? [t('export.preview.policyScrubPii')] : [])
                              ].join(', ')}
                            </span>
                          </div>
                        )}
                        <div className="flex justify-between gap-3">
                          <span className="text-redlog-text-dim shrink-0">{t('export.preview.scope')}</span>
                          <span data-testid="export-preview-scope" className="text-right text-redlog-text">
                            {(resolvedPlan.scopeSnapshot?.targets ?? []).length === 0
                              ? t(failedScopeFile ? 'project.scope.unknown' : 'export.preview.scopeNone')
                              : resolvedPlan.scopeSnapshot.targets.join(', ')}
                          </span>
                        </div>
                        <div className="flex justify-between gap-3" title={resolvedPlan.fingerprint}>
                          <span className="text-redlog-text-dim">{t('export.preview.fingerprint')}</span>
                          <span className="font-mono text-redlog-text">{resolvedPlan.fingerprint.slice(0, 12)}</span>
                        </div>
                        <div className="flex justify-between gap-3">
                          <span className="text-redlog-text-dim">{t('export.preview.boundary')}</span>
                          <span className="text-right text-redlog-text">
                            {formatDateTime(resolvedPlan.snapshot.takenAt, { seconds: true })}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-redlog-text-dim shrink-0">{t('export.preview.destination')}</span>
                          <span className="flex min-w-0 items-center gap-2">
                            <span data-testid="export-destination" title={destDir ?? defaultDir ?? undefined} className="min-w-0 truncate font-mono text-redlog-text">
                              {destDir ?? defaultDir ?? t('export.preview.destinationDefault')}
                            </span>
                            <button type="button" data-testid="export-change-destination" onClick={() => void changeDestination()} disabled={busy} className="shrink-0 text-redlog-text-dim underline hover:text-redlog-text disabled:opacity-40">
                              {t('export.preview.destinationChange')}
                            </button>
                          </span>
                        </div>
                      </div>
                    <InclusionBreakdown counts={resolvedPlan.counts} t={t} />
                    {/* Three different things that all used to read as "0
                        attachments": this format carries none, none were
                        referenced, or some could not be attached. */}
                    {!resolvedPlan.capabilities.attachments ? (
                      <div data-testid="export-preview-no-attachments" className="flex justify-between text-xs px-3 py-0.5">
                        <span className="text-redlog-text-dim">{t('export.preview.attachments')}</span>
                        <span className="text-redlog-text-faint">{t('export.preview.attachmentsUnsupported')}</span>
                      </div>
                    ) : (
                      <>
                        <PreviewRow label={t('export.preview.attachmentsExcludedByOperator')} value={resolvedPlan.counts.attachmentsExcludedByOperator ?? 0} />
                        <AttachmentList rows={resolvedPlan.attachments ?? []} onToggle={toggleAttachment} busy={busy || previewLoading} t={t} />
                      </>
                    )}
                    {/* Spec 080: only a bundle of the whole project can carry AI transcripts. */}
                    {resolvedPlan.request.format === 'bundle' && resolvedPlan.request.subset.kind === 'all' && (
                      <ExportTranscripts key={resolvedPlan.id} planId={resolvedPlan.id} locale={locale} disabled={busy || previewLoading} t={t} />
                    )}
                    </div>
                  </div>
                ) : previewError ? (
                  <div data-testid="export-preview-error" role="alert" className="px-3 py-2 text-xs text-redlog-danger">
                    <div>{t('export.failed', { label: pending?.label ?? t('export.title') })}: {previewError}</div>
                    <button type="button" onClick={() => { if (pending) updateDraft(draft) }} className="mt-2 text-redlog-danger underline hover:text-redlog-text">
                      {t('common.retry')}
                    </button>
                  </div>
                ) : null}
            </div>
            </>}
            </div>
            <div className="shrink-0 bg-redlog-surface border-t border-redlog-border px-3 py-2 flex gap-2 justify-end">
              <Button size="compact" level="quiet" type="button" onClick={closeAll} disabled={busy}>{t(completion ? 'common.close' : 'common.cancel')}</Button>
              {completion && <Button size="compact" level="secondary" onClick={() => openDialog()}>{t('export.another')}</Button>}
              {(completion || (resolvedPlan && !previewLoading)) && <Button size="compact" level="primary"
                data-testid={completion ? 'export-reveal' : 'export-confirm'}
                onClick={() => { if (completion) void reveal(); else void confirmExport() }}
                disabled={completion ? completion.availability !== 'available' : busy || !!runError || resolvedPlan?.counts.included === 0}
                aria-busy={busy}>
                {completion ? t('export.reveal') : busy ? (resolvedPlan ? t('export.runningCount', { count: resolvedPlan.counts.included.toLocaleString() }) : t('export.running')) : t('export.preview.confirm')}
              </Button>}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
