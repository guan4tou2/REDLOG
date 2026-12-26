import { ContentAnchorView } from './ContentAnchorView'
import type { ContentAnchor } from '../../../core/content-contract'
// The Inspector body for a marker (design turn 8b).
//
// Amending is a first-level action with no undo, and that is deliberate: the
// undo IS another amendment, because a correction that could be taken back
// silently would be an edit wearing a different name. So there is no confirm
// dialog and no undo toast — write it, and if it was wrong, write again.
//
// Everything arrives as props. No hook here reads a value from Timeline's body,
// so this component cannot participate in the temporal-dead-zone crash that has
// caught that file twice.

import { useState, useRef, useEffect, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { SectionLabel } from './SectionLabel'
import { useI18n } from '../i18n'
import { useProjectReadOnly } from '../lib/shellStore'
import { formatWhen, formatDateTime } from '../lib/time'
import { Button, FIELD_FOCUS_RING } from './Button'
import {
  AMENDMENT_READ_FIELDS, amendedFields, isMarkerAmendment,
  diffAgainst, type MarkerFold, type MarkerValues, type AmendableValues
} from '../lib/markerFold'
import { replayStore } from '../lib/replayStore'
import { isComposing } from '../lib/ime'
import type { RedLogEvent } from '../../../core/db/events'

export interface MarkerDetailProps {
  event: RedLogEvent
  /** Absent when this marker has never been amended. */
  fold: MarkerFold | undefined
  /** Screenshot events that name this marker as their cause. */
  linkedScreenshots: RedLogEvent[]
  operatorLabel: (id: string) => string
  onAmend: (markerId: string, changes: Partial<AmendableValues>) => void
  onSelect: (e: RedLogEvent) => void
  /** Fetch a marker that is outside the loaded page and select it. */
  onResolveOriginal: (markerId: string) => void
}

const d = (e: RedLogEvent): Record<string, unknown> => (e.data ?? {}) as Record<string, unknown>

export function MarkerDetail(props: MarkerDetailProps): JSX.Element {
  const { event, fold } = props
  const { t } = useI18n()
  // An archived project amends nothing (UI v2 §10.2): disabled, with the reason.
  const readOnly = useProjectReadOnly()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<AmendableValues>({ title: '', notes: '' })
  const titleRef = useRef<HTMLInputElement>(null)

  const data = d(event)
  const effective: MarkerValues = fold?.effective ?? {
    title: typeof data.title === 'string' ? data.title : '',
    notes: typeof data.notes === 'string' ? data.notes : '',
    // A mark written without a severity has none; nothing here makes one up.
    ...(typeof data.severity === 'string' ? { severity: data.severity } : {})
  }

  // A new selection is a different marker; never carry a half-typed correction
  // across to one.
  useEffect(() => { setEditing(false) }, [event.id])
  useEffect(() => { if (editing) titleRef.current?.focus() }, [editing])

  if (isMarkerAmendment(event)) return <AmendmentView {...props} />

  const startEdit = (): void => {
    // Seeded from what is on screen, not from what was first written —
    // otherwise opening the editor silently reverts two earlier corrections.
    setDraft({ title: effective.title, notes: effective.notes })
    setEditing(true)
  }

  const commit = (): void => {
    const changes = diffAgainst(effective, draft)
    // An unchanged draft writes nothing. A vacuous amendment would still be a
    // permanent signed row saying an operator changed something.
    if (Object.keys(changes).length === 0) { setEditing(false); return }
    props.onAmend(event.id, changes)
    setEditing(false)
  }

  // Enter commits from the title, ⌘↩ / Ctrl↩ from anywhere, Esc cancels. Both
  // keys stop here: the Timeline's window handler reads plain Enter as
  // "toggle the Inspector" and Esc as "close it", and only exempts real text
  // inputs — so a button with focus would otherwise close the panel
  // mid-edit.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (isComposing(e)) return
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation()
      setEditing(false)
      return
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault(); e.stopPropagation()
      commit()
    }
  }

  return (
    <div className="mt-2 space-y-3">
      {data.contentAnchor && typeof data.contentAnchor==='object' ? <ContentAnchorView key={event.id} anchor={data.contentAnchor as ContentAnchor} /> : null}
      {editing ? (
        <div className="space-y-2" onKeyDown={onKeyDown} data-testid="marker-amend-form">
          <input
            ref={titleRef}
            data-testid="marker-amend-title"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !isComposing(e)) { e.preventDefault(); e.stopPropagation(); commit() } }}
            className={`w-full px-2 py-1.5 bg-redlog-bg border border-redlog-border rounded text-sm text-redlog-text focus:border-redlog-accent ${FIELD_FOCUS_RING}`}
            aria-label={t('marker.field.title')}
          />
          <textarea
            data-testid="marker-amend-notes"
            value={draft.notes}
            onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
            rows={3}
            className={`w-full px-2 py-1.5 bg-redlog-bg border border-redlog-border rounded text-xs text-redlog-text font-mono focus:border-redlog-accent ${FIELD_FOCUS_RING}`}
            aria-label={t('marker.field.notes')}
          />
          <p className="text-xs text-redlog-text-dim">{t('marker.amendKeysHint')}</p>
          <div className="flex items-center gap-2">
            <Button level="primary" data-testid="marker-amend-commit" onClick={commit}>
              {t('marker.amendSave')}
            </Button>
            <Button level="quiet" data-testid="marker-amend-cancel" onClick={() => setEditing(false)}>
              {t('marker.amendCancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <p className="text-sm text-redlog-text">{effective.title}</p>
          {(effective.severity !== undefined || typeof data.category === 'string') && (
            <p className="text-xs text-redlog-text-dim">
              {[
                effective.severity !== undefined ? t(`marker.severity.${effective.severity}`) : null,
                typeof data.category === 'string' ? t(`marker.category.${data.category}`) : null
              ].filter((x) => x !== null).join(' · ')}
            </p>
          )}
          {effective.notes && (
            <p className="text-xs text-redlog-text-dim font-mono whitespace-pre-wrap leading-relaxed">{effective.notes}</p>
          )}
          <div className="flex items-center gap-2">
            <Button level="quiet" data-testid="marker-amend" onClick={startEdit} className="!h-7 !px-2 !text-xs"
              disabled={readOnly} title={readOnly ? t('shell.readOnlyBlocked') : undefined}>
              {t('marker.amend')}
            </Button>
            <ReplayAtTime atMs={typeof data.atTimestamp === 'number' ? data.atTimestamp : event.timestamp} />
          </div>
        </div>
      )}

      <ImmutableBlock {...props} />

      {/* §22 — a noun does not appear before its data exists. Most markers are
          never amended, and the Inspector is an 18vh panel. */}
      {fold && fold.amendCount > 0 && (
        <div data-testid="marker-history">
          <SectionLabel className="mb-1">
            {t('marker.amendHistory', { count: fold.amendCount })}
          </SectionLabel>
          <ul className="space-y-1">
            {fold.history.map((h) => (
              <li key={h.event.id} data-testid="marker-history-row" className="flex items-baseline gap-2 text-xs">
                <span className="text-redlog-text-faint font-mono tabular-nums shrink-0">
                  {formatWhen(h.event.timestamp, { seconds: true })}
                </span>
                <span className="text-redlog-text-dim shrink-0 max-w-[100px] truncate" title={h.event.operatorId}>
                  {props.operatorLabel(h.event.operatorId)}
                </span>
                <span className="text-redlog-text-dim truncate" title={changeText(h.changes, t)}>
                  {changeText(h.changes, t)}
                </span>
                <button
                  type="button"
                  onClick={() => props.onSelect(h.event)}
                  className="ml-auto shrink-0 text-redlog-text-dim hover:text-redlog-text underline decoration-dotted"
                >
                  {t('marker.amendView')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

type Translate = (k: string, v?: Record<string, string | number>) => string

/** One line per amendment. A structurally valid row that applies nothing still
 *  says so rather than rendering blank — the count must never describe more
 *  rows than the operator can see. */
function changeText(changes: MarkerFold['history'][number]['changes'], t: Translate): string {
  if (changes.length === 0) return t('marker.amendNoApplicable')
  return changes.map((c) => (
    c.field === 'notes'
      ? t('marker.amendDiffNotes')
      // A mark with no severity has no previous value to show: a first
      // severity reads as set, never as a change from `info`.
      : c.from === undefined
        ? t('marker.amendDiffSet', { field: t(`marker.field.${c.field}`), to: String(c.to) })
        : t('marker.amendDiff', { field: t(`marker.field.${c.field}`), from: String(c.from), to: String(c.to) })
  )).join(' · ')
}

/** The context a migrated bookmark captured, one entry per field that is there
 *  and non-empty. It came from an old table, so every field is read as what it
 *  might not be. */
function bookmarkContextFields(bookmark: unknown): Array<{ label: string; value: string }> {
  if (bookmark === null || typeof bookmark !== 'object') return []
  const context = (bookmark as { context?: unknown }).context
  if (context === null || typeof context !== 'object') return []
  const c = context as Record<string, unknown>
  const text = (key: string): string | null => (typeof c[key] === 'string' && c[key] !== '' ? c[key] as string : null)
  const out: Array<{ label: string; value: string }> = []
  const browserUrl = text('browserUrl')
  if (browserUrl) out.push({ label: 'marker.readonly.bookmarkBrowserUrl', value: browserUrl })
  const browserTitle = text('browserTitle')
  if (browserTitle) out.push({ label: 'marker.readonly.bookmarkBrowserTitle', value: browserTitle })
  const externalIP = text('externalIP')
  if (externalIP) out.push({ label: 'marker.readonly.bookmarkExternalIp', value: externalIP })
  const last = c.lastKnownExternalIP
  if (last !== null && typeof last === 'object') {
    const { address, readAt } = last as { address?: unknown; readAt?: unknown }
    if (typeof address === 'string' && address !== '') {
      out.push({
        label: 'marker.readonly.bookmarkLastKnownIp',
        value: typeof readAt === 'number' && readAt > 0 ? `${address} · ${formatDateTime(readAt, { seconds: true })}` : address
      })
    }
  }
  const lastCommand = text('lastCommand')
  if (lastCommand) out.push({ label: 'marker.readonly.bookmarkLastCommand', value: lastCommand })
  return out
}

/** What an amendment cannot touch, and one line each on why. Rows appear only
 *  when the field is actually present, so a marker dropped without a URL shows
 *  no URL row rather than an empty one. */
function ImmutableBlock({ event, linkedScreenshots, operatorLabel }: MarkerDetailProps): JSX.Element {
  const { t } = useI18n()
  const data = d(event)
  const at = data.atTimestamp
  const causes = Array.isArray(data._causes) ? (data._causes as unknown[]).filter((c) => typeof c === 'string') : []

  const rows: Array<{ label: string; why: string; value: string }> = [
    { label: t('marker.readonly.recordedAt'), why: t('marker.readonly.recordedAtWhy'), value: formatDateTime(event.timestamp, { seconds: true }) }
  ]
  if (typeof at === 'number' && at > 0) {
    rows.push({ label: t('marker.readonly.atTimestamp'), why: t('marker.readonly.atTimestampWhy'), value: formatDateTime(at, { seconds: true }) })
  }
  if (data.bookmark !== null && typeof data.bookmark === 'object') {
    rows.push({ label: t('marker.readonly.bookmark'), why: t('marker.readonly.bookmarkWhy'), value: t('marker.readonly.bookmarkValue') })
  }
  if (typeof data.url === 'string' && data.url) {
    rows.push({ label: t('marker.readonly.url'), why: t('marker.readonly.urlWhy'), value: data.url })
  }
  for (const field of bookmarkContextFields(data.bookmark)) {
    rows.push({ label: t(field.label), why: t('marker.readonly.bookmarkContextWhy'), value: field.value })
  }
  if (typeof data.category === 'string') {
    rows.push({ label: t('marker.readonly.category'), why: t('marker.readonly.categoryWhy'), value: t(`marker.category.${data.category}`) })
  }
  rows.push({ label: t('marker.readonly.operator'), why: t('marker.readonly.operatorWhy'), value: operatorLabel(event.operatorId) })
  if (linkedScreenshots.length > 0) {
    rows.push({ label: t('marker.readonly.screenshot'), why: t('marker.readonly.screenshotWhy'), value: String(linkedScreenshots.length) })
  }
  if (causes.length > 0) {
    rows.push({ label: t('marker.readonly.sourceEvent'), why: t('marker.readonly.sourceEventWhy'), value: String(causes[0]) })
  }
  if (event.hash) {
    rows.push({ label: t('marker.readonly.hash'), why: t('marker.readonly.hashWhy'), value: `${event.hash.slice(0, 12)}…` })
  }

  return (
    <div>
      <SectionLabel className="mb-1">
        {t('marker.readonly.heading')}
      </SectionLabel>
      <ul className="space-y-0.5">
        {rows.map((r) => (
          <li key={r.label} className="flex items-baseline gap-2 text-xs">
            <span className="text-redlog-text-dim shrink-0 w-20">{r.label}</span>
            <span className="text-redlog-text-dim font-mono tabular-nums truncate" title={`${r.value}\n${r.why}`}>{r.value}</span>
            <span className="text-redlog-text-faint truncate ml-auto" title={r.why}>{r.why}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ReplayAtTime({ atMs }: { atMs: number }): JSX.Element {
  const { t } = useI18n()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const r = await window.redlog.terminal.replayAtTime(atMs)
      if (!r || !r.ok) { setError(r?.error ?? t('marker.replayAtTime.noSession')); return }
      replayStore.open({
        events: r.events ?? [],
        truncated: Boolean(r.truncated),
        initialSeekMs: r.seekMs
      })
    } finally {
      setLoading(false)
    }
  }
  return (
    <div className="flex items-center gap-2">
      <Button size="compact" level="quiet"
        onClick={load}
        disabled={loading}
      >{loading ? t('marker.replayAtTime.loading') : t('marker.replayAtTime')}</Button>
      {error && <span className="text-xs text-redlog-text-dim">{error}</span>}
    </div>
  )
}

/** Selected an amendment row directly — from its own dot, a search hit or the
 *  history list. It reads as what it is, and offers the way back to the finding
 *  it corrects even when that row is outside the loaded page. */
function AmendmentView({ event, onResolveOriginal }: MarkerDetailProps): JSX.Element {
  const { t } = useI18n()
  const data = d(event)
  const markerId = String(data.markerId ?? '')
  const fields = amendedFields(event)

  return (
    <div className="mt-2 space-y-2" data-testid="marker-amendment-view">
      <p className="text-sm text-redlog-text">
        {t('marker.amendmentRow', {
          title: markerId,
          fields: fields.map((f) => t(`marker.field.${f}`)).join('、')
        })}
      </p>
      <ul className="space-y-0.5">
        {AMENDMENT_READ_FIELDS.filter((f) => data[f] !== undefined).map((f) => (
          <li key={f} className="flex items-baseline gap-2 text-xs">
            <span className="text-redlog-text-dim shrink-0 w-20">{t(`marker.field.${f}`)}</span>
            <span className="text-redlog-text font-mono truncate" title={String(data[f])}>
              {f === 'severity' ? t(`marker.severity.${String(data[f])}`) : String(data[f])}
            </span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        data-testid="marker-amend-resolve-original"
        onClick={() => onResolveOriginal(markerId)}
        className="text-xs text-redlog-text-dim hover:text-redlog-text underline decoration-dotted"
      >
        {t('timeline.detail.causeUnpaged')}
      </button>
    </div>
  )
}
