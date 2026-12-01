import type { ContentAnchor } from '../../../core/content-contract'
import { useState, useEffect, useRef, useCallback } from 'react'
import { useI18n } from '../i18n'
import { useFocusTrap } from '../lib/useFocusTrap'
import { formatTime, formatWhen } from '../lib/time'
import { Button, FIELD_FOCUS_RING } from './Button'
import { toast } from './Toast'
import { isComposing } from '../lib/ime'

const SEVERITIES = ['info', 'important', 'critical'] as const
const CATEGORIES = [
  'initial_access', 'privilege_escalation', 'lateral_movement',
  'exfiltration', 'persistence', 'key_step', 'failed_attempt', 'custom'
] as const

interface EventMarkerProps {
  onClose: () => void
  // v0.6.87 C1: when set, marker is stamped "for" this wall-clock timestamp
  // (usually from a right-click on Timeline at a specific position). The
  // chain event is still created at Date.now() — timestamp forging would
  // break the audit chain — but data.atTimestamp preserves the intended
  // moment for Timeline rendering.
  atTimestamp?: number
  /** A frame the shortcut took before RedLog came forward (UI/UX audit F2). */
  contentAnchor?: ContentAnchor
  heldFrame?: string
  /** What was typed when the dialog was last dismissed with Escape or a click
   *  outside; the owner holds it for the open project. */
  draft?: MarkerDraft | null
  /** The draft to keep, or null once it is saved or cancelled. */
  onDraftChange?: (draft: MarkerDraft | null) => void
}

export interface MarkerDraft { title: string; notes: string }

/** Stored when the title is left empty. Not translated and not timed: the title
 *  is inside the row's hash, so it must read the same in every locale, display
 *  zone and machine. The row carries its own time. */
const UNTITLED_MARK = 'Mark'

export default function EventMarker({ onClose, atTimestamp, heldFrame, contentAnchor, draft, onDraftChange }: EventMarkerProps): JSX.Element {
  const [title, setTitle] = useState(draft?.title ?? '')
  const [notes, setNotes] = useState(draft?.notes ?? '')
  const [url, setUrl] = useState('')
  const [severity, setSeverity] = useState<string>('info')
  const [category, setCategory] = useState<string>('custom')
  const [withScreenshot, setWithScreenshot] = useState(false)
  const [saving, setSaving] = useState(false)
  const { t } = useI18n()

  // Prefilled once from the browser connector, then left alone. A poll would
  // fight the operator: they open the dialog BECAUSE of the page they are on,
  // and a later refresh would overwrite what they came to record. Silent on
  // failure — no connector is the normal case.
  useEffect(() => {
    void window.redlog.cdp.getTab()
      .then((tab) => { if (tab?.url) setUrl(tab.url) })
      .catch(() => { /* no browser connected */ })
  }, [])

  // The dialog used to focus itself once and stop there, so Tab walked out
  // into the page behind it (§4). Trap it, and take Escape at the window
  // rather than from a keydown on the backdrop — the backdrop only sees the
  // key if focus happens to be inside it, which is exactly the case that was
  // broken. Backdrop click still covers mouse dismiss.
  // Escape and the backdrop close the dialog and hand the typed title and notes
  // to the owner, so opening it again shows them. Save and Cancel drop them.
  const hasDraft = title.trim() !== '' || notes.trim() !== ''
  const dismiss = useCallback((): void => {
    onDraftChange?.(hasDraft ? { title, notes } : null)
    onClose()
  }, [onClose, onDraftChange, hasDraft, title, notes])
  const cancel = (): void => { onDraftChange?.(null); onClose() }
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLInputElement | null>(null)
  useFocusTrap(dialogRef, true, titleRef)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Escape that cancels an input-method candidate is not a dismiss.
      if (e.key !== 'Escape' || isComposing(e)) return
      // This Escape is the dialog's and closes nothing behind it.
      e.preventDefault(); e.stopPropagation()
      dismiss()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [dismiss])

  const handleSave = async () => {
    if (saving) return
    setSaving(true)
    const ts = formatTime(Date.now(), { seconds: true })
    let markerEvent: { id?: string } | null = null
    try {
      markerEvent = await window.redlog.marker.create({
        title: title.trim() || UNTITLED_MARK,
        notes, severity, category,
        ...(contentAnchor ? { contentAnchor } : {}),
        ...(url.trim() ? { url: url.trim() } : {}),
        ...(atTimestamp ? { atTimestamp } : {})
      }) as { id?: string } | null
      if (!markerEvent?.id) throw new Error(t('marker.amendErr.noActiveProject'))
    } catch (err) {
      // Keep the dialog and the draft: the marker is the operator's claim,
      // and losing it silently is worse than asking them to press again.
      setSaving(false)
      toast(t('marker.saveFailed'), {
        type: 'error',
        why: t('marker.saveFailedWhy'),
        detail: err instanceof Error ? err.message : String(err)
      })
      return
    }
    // The screenshot is opt-in: the box starts unchecked on every mark.
    // v0.6.89 `_causes`: pass the marker event id so focus chain links
    // marker → screenshot → (later screenshot_deleted).
    // The marker is already in the chain here, so a failed screenshot is
    // reported on its own and does not undo or block it.
    let shotFailed: string | null = null
    if (withScreenshot) {
      try {
        // The frame from when the shortcut fired, else one taken with RedLog
        // off screen — never a picture of this dialog.
        const shot = await window.redlog.screenshot.capture(markerEvent.id, { heldFrame, hideOwnWindows: true })
        if (!shot) shotFailed = t('palette.screenshotNotSavedWhy')
      } catch (err) {
        shotFailed = err instanceof Error ? err.message : String(err)
      }
    }
    setSaving(false)
    onDraftChange?.(null)
    toast(t('marker.saved', { time: ts }), 'success')
    if (shotFailed) toast(t('marker.screenshotFailed'), { type: 'warning', why: shotFailed })
    onClose()
  }

  const severityColor = {
    info: 'border-redlog-cyan/50 text-redlog-cyan',
    important: 'border-yellow-500/50 text-yellow-400',
    critical: 'border-red-500/50 text-red-400'
  }

  return (
    <div
      className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 select-text"
      onClick={dismiss}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('marker.title')}
        tabIndex={-1}
        className="bg-redlog-surface border border-redlog-border rounded-xl w-[420px] max-h-[calc(100dvh_-_2rem)] flex flex-col p-pad gap-3 outline-none"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !saving) handleSave() }}
      >
        <h3 className="text-sm font-semibold text-redlog-text">
          {t('marker.title')}
          {atTimestamp && (
            <span className="ml-2 text-xs text-amber-400/80 font-mono font-normal">
              {t('marker.atTimestamp', { time: formatWhen(atTimestamp, { seconds: true }) })}
            </span>
          )}
        </h3>

        <div className="min-h-0 overflow-y-auto space-y-3">
        <input
          ref={titleRef}
          type="text"
          placeholder={t('marker.placeholder')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isComposing(e)) { e.stopPropagation(); if (!saving) handleSave() } }}
          className={`w-full bg-redlog-surface border border-redlog-border rounded px-3 py-2 text-sm text-redlog-text placeholder-redlog-text-faint focus:border-redlog-accent ${FIELD_FOCUS_RING}`}
        />

        <input
          type="text"
          placeholder={t('marker.fieldUrlPlaceholder')}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-label={t('marker.fieldUrl')}
          className={`w-full bg-redlog-surface border border-redlog-border rounded px-3 py-2 text-xs text-redlog-text font-mono placeholder-redlog-text-faint focus:border-redlog-accent ${FIELD_FOCUS_RING}`}
        />

        <div className="flex gap-1" role="group" aria-label={t('marker.field.severity')}>
          {SEVERITIES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={severity === s}
              onClick={() => setSeverity(s)}
              className={`px-3 py-1 text-xs rounded border transition-colors
                ${severity === s ? severityColor[s] : 'border-redlog-border text-redlog-text-dim'}`}
            >
              {t(`marker.severity.${s}`)}
            </button>
          ))}
        </div>

        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label={t('marker.field.category')}
          className={`w-full bg-redlog-surface border border-redlog-border rounded px-3 py-1.5 text-xs text-redlog-text focus:border-redlog-accent ${FIELD_FOCUS_RING}`}
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>{t(`marker.category.${c}`)}</option>
          ))}
        </select>

        <textarea
          placeholder={t('marker.notes')}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          aria-label={t('marker.field.notes')}
          className={`w-full bg-redlog-surface border border-redlog-border rounded px-3 py-2 text-xs text-redlog-text placeholder-redlog-text-faint focus:border-redlog-accent resize-none ${FIELD_FOCUS_RING}`}
        />

        <p className="text-xs text-redlog-text-faint">{t('marker.immutableHint')}</p>

        <label className="flex items-center gap-2 min-h-8 py-1 cursor-pointer text-xs text-redlog-text-dim">
          <input
            type="checkbox"
            checked={withScreenshot}
            onChange={(e) => setWithScreenshot(e.target.checked)}
            className="w-4 h-4 shrink-0 accent-red-600"
          />
          <span className="min-w-0 flex-1">{t('marker.withScreenshot')}</span>
        </label>

        </div>
        <div className="flex shrink-0 gap-2 justify-end">
          <Button onClick={cancel}>
            {t('marker.cancel')}
          </Button>
          <Button level="primary" onClick={handleSave} disabled={saving}>
            {saving ? t('marker.saving') : t('marker.submit')}
          </Button>
        </div>
      </div>
    </div>
  )
}
