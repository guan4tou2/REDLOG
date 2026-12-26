import type { ContentAnchor } from '../../../core/content-contract'
import { useState, useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Flag } from 'lucide-react'
import { useI18n } from '../i18n'
import { formatTime, formatWhen } from '../lib/time'
import type { MarkEventAnchor } from '../lib/markAnchor'
import { Button, FIELD_FOCUS_RING } from './Button'
import { IconButton } from './IconButton'
import { toast } from './Toast'
import { isComposing } from '../lib/ime'
import { useTick } from '../lib/useTick'

interface EventMarkerProps {
  onClose: () => void
  /** The event the page has selected. The mark cites it and is placed at its
   *  time; with none, the mark is made now. */
  anchor?: MarkEventAnchor | null
  // v0.6.87 C1: when set, marker is stamped "for" this wall-clock timestamp
  // (usually from a right-click on Timeline at a specific position). The
  // chain event is still created at Date.now() — timestamp forging would
  // break the audit chain — but data.atTimestamp preserves the intended
  // moment for Timeline rendering.
  atTimestamp?: number
  /** A frame the shortcut took before RedLog came forward (UI/UX audit F2). */
  contentAnchor?: ContentAnchor
  heldFrame?: string
  /** What was typed when the row was last dismissed with Escape; the owner
   *  holds it for the open project. */
  draft?: MarkerDraft | null
  /** The draft to keep, or null once it is saved. */
  onDraftChange?: (draft: MarkerDraft | null) => void
}

export interface MarkerDraft { title: string; notes: string }

/** The time of saving, drawn beside 「現在」 and kept current while the row is
 *  open. Its own component so a tick redraws this span and not the row. */
function NowTime(): JSX.Element {
  const now = useTick(1000)
  return <time className="font-mono tabular-nums">{formatTime(now, { seconds: true })}</time>
}

/** What the mark will be attached to, in one truncating line. */
function MarkAnchorLabel({ anchor, atTimestamp, content }: { anchor?: MarkEventAnchor | null; atTimestamp?: number; content: boolean }): JSX.Element {
  const { t } = useI18n()
  let text: string
  let body: JSX.Element
  if (content) {
    text = t('marker.anchor.selection')
    body = <>{text}</>
  } else if (atTimestamp) {
    text = t('marker.atTimestamp', { time: formatWhen(atTimestamp, { seconds: true }) })
    body = <>{text}</>
  } else if (anchor) {
    const when = formatWhen(anchor.ts, { seconds: true })
    text = `${when} ${anchor.title}`
    body = <><time className="font-mono tabular-nums">{when}</time> {anchor.title}</>
  } else {
    text = t('marker.anchor.now')
    body = <>{text} <NowTime /></>
  }
  return <span data-testid="mark-anchor" title={text} className="min-w-0 shrink truncate text-redlog-text-dim">{body}</span>
}

export default function EventMarker({ onClose, anchor, atTimestamp, heldFrame, contentAnchor, draft, onDraftChange }: EventMarkerProps): JSX.Element {
  const [title, setTitle] = useState(draft?.title ?? '')
  const [notes, setNotes] = useState(draft?.notes ?? '')
  const [url, setUrl] = useState('')
  const [withScreenshot, setWithScreenshot] = useState(false)
  // UI v2 §13.6/§13.7: a mark or a cleanup to-do (Spec 081 `category`).
  // Every opening starts on a plain mark.
  const [kind, setKind] = useState<'mark' | 'cleanup'>('mark')
  const kindRadios = useRef<Partial<Record<'mark' | 'cleanup', HTMLButtonElement | null>>>({})
  // Kept notes are shown, not held out of sight: what a save writes is on screen.
  const [moreOpen, setMoreOpen] = useState(() => (draft?.notes ?? '').trim() !== '')
  const [saving, setSaving] = useState(false)
  const { t } = useI18n()
  // A mark that cites a selected event takes that row's target in the main
  // process; only one that cites nothing is recorded against the operator's.
  const cites = !contentAnchor && !atTimestamp && anchor ? anchor : null
  const [target, setTarget] = useState<string | null>(null)
  useEffect(() => {
    window.redlog.targetContext.get().then(setTarget).catch(() => { /* none selected */ })
    return window.redlog.targetContext.onChange(setTarget)
  }, [])

  // The page's address is offered when the options are opened, where it can be
  // seen, and once: a poll would overwrite what the operator came to record.
  // It used to be fetched as the dialog opened, and the dialog showed it. A
  // row whose options are closed would write an address nobody looked at into
  // the chain, so a closed row writes none (see the save). Silent on failure:
  // no connector is the normal case.
  const offered = useRef(false)
  useEffect(() => {
    if (!moreOpen || offered.current) return
    offered.current = true
    void window.redlog.cdp.getTab()
      .then((tab) => { const offer = tab?.url; if (offer) setUrl((typed) => typed || offer) })
      .catch(() => { /* no browser connected */ })
  }, [moreOpen])

  const titleRef = useRef<HTMLInputElement | null>(null)
  // ⌘⇧M from the terminal or a filter field: the row takes focus to its
  // title, and when it closes — saved or Escape — focus goes back to where it
  // was, so the next keystroke lands where the operator was typing. Read at
  // the first render, before the effect below moves focus.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null))
  useEffect(() => { titleRef.current?.focus() }, [])
  useEffect(() => () => {
    // Only when focus went down with the row: if the operator clicked
    // somewhere else first, that is where they are now.
    const now = document.activeElement
    if (now && now !== document.body) return
    if (opener && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true })
  }, [opener])

  // Escape closes the row and hands what was typed to the owner, so opening it
  // again shows it. The page behind stays usable, so only an Escape pressed in
  // the row is the row's.
  const dismiss = (): void => {
    const kept = title.trim() !== '' || notes.trim() !== ''
    onDraftChange?.(kept ? { title, notes } : null)
    onClose()
  }

  const handleSave = async () => {
    const text = title.trim()
    if (saving || !text) return
    setSaving(true)
    const ts = formatTime(Date.now(), { seconds: true })
    let markerEvent: { id?: string } | null = null
    // A fragment of content, then a time the operator pointed at, then the
    // selected event, else now. Only the selected event is cited as a cause;
    // a fragment already carries its event.
    const placedAt = atTimestamp ?? cites?.ts
    try {
      markerEvent = await window.redlog.marker.create({
        title: text,
        notes,
        ...(kind === 'cleanup' ? { category: 'cleanup' as const } : {}),
        ...(contentAnchor ? { contentAnchor } : {}),
        // Only an address that is on screen: the offered one is not the
        // operator's until they have seen it.
        ...(moreOpen && url.trim() ? { url: url.trim() } : {}),
        ...(placedAt ? { atTimestamp: placedAt } : {}),
        ...(cites ? { causes: [cites.id] } : {})
      }) as { id?: string } | null
      if (!markerEvent?.id) throw new Error(t('marker.amendErr.noActiveProject'))
    } catch (err) {
      // Keep the row and the draft: the marker is the operator's claim,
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
        // off screen.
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

  const fieldClass = `bg-redlog-surface border border-redlog-border rounded px-3 text-redlog-text placeholder-redlog-text-faint focus:border-redlog-accent ${FIELD_FOCUS_RING}`

  return (
    <div
      role="form"
      aria-label={t('marker.title')}
      data-testid="mark-line"
      className="shrink-0 border-b border-redlog-border bg-redlog-surface px-pad py-2 text-xs select-text"
      onKeyDown={(e) => {
        // Escape that cancels an input-method candidate is not a dismiss.
        if (e.key !== 'Escape' || isComposing(e)) return
        e.preventDefault(); e.stopPropagation()
        dismiss()
      }}
    >
      <div className="flex items-center gap-2">
        <Flag size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-redlog-accent" />
        <div role="radiogroup" aria-label={t('marker.kind')} data-testid="mark-kind" className="flex shrink-0 items-center gap-1">
          {(['mark', 'cleanup'] as const).map((k) => (
            // WAI-ARIA radio group: an arrow checks the other radio and moves
            // the focus to it, so focus never stays on an unchecked one.
            <Button key={k} type="button" size="compact" level="quiet" role="radio" aria-checked={kind === k} disabled={saving}
              ref={(el) => { kindRadios.current[k] = el }}
              onClick={() => setKind(k)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                e.preventDefault()
                const next = kind === 'mark' ? 'cleanup' : 'mark'
                setKind(next)
                kindRadios.current[next]?.focus()
              }}
              tabIndex={kind === k ? 0 : -1}
            >{t(k === 'mark' ? 'marker.kind.mark' : 'marker.kind.cleanup')}</Button>
          ))}
        </div>
        <MarkAnchorLabel anchor={anchor} atTimestamp={atTimestamp} content={!!contentAnchor} />
        {cites === null && target && (
          <span data-testid="mark-target" title={t('marker.targetWhy')} className="max-w-[30%] shrink-0 truncate font-mono text-redlog-text-dim">{t('marker.target', { target })}</span>
        )}
        <input
          ref={titleRef}
          type="text"
          placeholder={t('marker.placeholder')}
          aria-label={t('marker.field.title')}
          value={title}
          readOnly={saving}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); e.stopPropagation(); void handleSave() } }}
          className={`${fieldClass} h-8 min-w-[50%] flex-1 text-sm`}
        />
        <IconButton
          label={t('marker.options')}
          aria-expanded={moreOpen}
          aria-controls="mark-line-options"
          onClick={() => setMoreOpen((open) => !open)}
          className="shrink-0 text-redlog-text-dim hover:text-redlog-text"
        >
          {moreOpen ? <ChevronUp size={16} strokeWidth={1.75} aria-hidden /> : <ChevronDown size={16} strokeWidth={1.75} aria-hidden />}
        </IconButton>
        <kbd aria-hidden className="shrink-0 font-mono text-redlog-text-faint">⏎</kbd>
        <kbd aria-hidden className="shrink-0 font-mono text-redlog-text-faint">Esc</kbd>
      </div>

      {moreOpen && (
        <div id="mark-line-options" data-testid="mark-line-options" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
          <textarea
            rows={2}
            placeholder={t('marker.notes')}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            aria-label={t('marker.field.notes')}
            className={`${fieldClass} w-full resize-y py-1.5`}
          />
          <input
            type="text"
            placeholder={t('marker.fieldUrlPlaceholder')}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-label={t('marker.fieldUrl')}
            className={`${fieldClass} h-7 min-w-48 flex-1 font-mono`}
          />
          <label className="flex min-h-7 cursor-pointer items-center gap-2 text-redlog-text-dim">
            <input
              type="checkbox"
              checked={withScreenshot}
              onChange={(e) => setWithScreenshot(e.target.checked)}
              className="h-4 w-4 shrink-0 accent-redlog-accent"
            />
            <span>{t('marker.withScreenshot')}</span>
          </label>
          <p className="w-full text-redlog-text-faint">{t('marker.immutableHint')}</p>
        </div>
      )}
    </div>
  )
}
