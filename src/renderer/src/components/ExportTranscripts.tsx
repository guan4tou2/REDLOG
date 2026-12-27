// Spec 080: AI transcripts in a whole-project bundle, by the operator's
// approval. Closed by default and loads nothing until opened. Nothing is
// ticked for the operator. Approving asks main, which shows its own dialog
// naming each session and its counts; only the include button there writes
// the approval. Mounted with the plan's id as its key, so a new plan starts
// again from nothing.

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from './Button'
import type { RawTranscriptPreviewSession } from '../../../preload/api-contract'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** The masked text shown before "Show all". The bytes approved are the whole
 *  file either way; this only bounds what is drawn. */
const SHOWN_CHARS = 20_000

const KNOWN_ERRORS: ReadonlySet<string> = new Set(['raw-transcripts-changed', 'raw-transcripts-need-whole-bundle', 'raw-transcripts-withheld', 'raw-transcripts-not-text', 'not-main-window', 'approval-pending'])

function sessionName(s: RawTranscriptPreviewSession): string {
  return `${s.agentKind ?? '?'} ${s.sessionId ?? s.path.replace(/^agent-transcripts\//, '')}`
}

function SessionRow({ session, checked, locked, onToggle, t }: {
  session: RawTranscriptPreviewSession
  checked: boolean
  locked: boolean
  onToggle: () => void
  t: Translate
}): JSX.Element {
  const [shown, setShown] = useState(false)
  const [all, setAll] = useState(false)
  const contentId = useId()
  const available = session.status === 'available'
  const name = sessionName(session)
  const rules = Object.entries(session.replacements ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([rule, n]) => `${rule} ${n}`)
  const content = session.content ?? ''
  return (
    <li data-testid="export-transcript-session" data-status={session.status} className="py-1.5">
      <label className={`flex items-start gap-2 min-h-8 ${available && !locked ? 'cursor-pointer' : ''}`}>
        <input type="checkbox" checked={checked} disabled={!available || locked} onChange={onToggle}
          aria-label={name} className="mt-0.5 w-4 h-4 shrink-0 accent-red-600" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-redlog-text" title={name}>{name}</span>
          {available ? (
            <span className="block text-redlog-text-faint">
              {t('export.transcripts.counts', { lines: session.lines ?? 0, changed: session.changedLines ?? 0, bytes: (session.bytes ?? 0).toLocaleString() })}
            </span>
          ) : (
            <span className="block text-redlog-warn">{t(`export.transcripts.status.${session.status}`, { count: session.withheldRows })}</span>
          )}
          {rules.length > 0 && <span className="block text-redlog-text-faint">{t('export.transcripts.replaced', { list: rules.join(', ') })}</span>}
        </span>
      </label>
      {available && (
        <div className="pl-6">
          <Button type="button" size="compact" level="quiet" aria-expanded={shown} aria-controls={contentId}
            data-testid="export-transcript-show" onClick={() => setShown((v) => !v)}>
            {t(shown ? 'export.transcripts.hide' : 'export.transcripts.show')}
          </Button>
          <div id={contentId} hidden={!shown}>
            {shown && <>
              <pre tabIndex={0} aria-label={t('export.transcripts.contentLabel', { name })} data-testid="export-transcript-content"
                className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border border-redlog-border bg-redlog-elevated p-2 font-mono text-redlog-text">
                {all ? content : content.slice(0, SHOWN_CHARS)}
              </pre>
              {!all && content.length > SHOWN_CHARS && (
                <Button type="button" size="compact" level="quiet" onClick={() => setAll(true)}>
                  {t('export.transcripts.showAll', { count: content.length.toLocaleString() })}
                </Button>
              )}
            </>}
          </div>
        </div>
      )}
    </li>
  )
}

export function ExportTranscripts({ planId, locale, disabled, t }: {
  planId: string
  locale: 'en' | 'zh-TW'
  /** The dialog is exporting or resolving. */
  disabled: boolean
  t: Translate
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sessions, setSessions] = useState<RawTranscriptPreviewSession[] | null>(null)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [asking, setAsking] = useState(false)
  const [approveError, setApproveError] = useState<string | null>(null)
  const [approved, setApproved] = useState<number | null>(null)
  const contentId = useId()
  const live = useRef(true)
  const approvedRef = useRef(false)
  const approveButton = useRef<HTMLButtonElement>(null)
  const withdrawButton = useRef<HTMLButtonElement>(null)
  const focusNext = useRef<'approve' | 'withdraw' | null>(null)

  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      // A dialog closed without exporting leaves no approval behind in main.
      if (approvedRef.current) void window.redlog.data.withdrawRawTranscripts(planId).catch(() => {})
    }
  }, [planId])
  // In the commit that swaps Approve for Withdraw (or back), not after it: a
  // passive effect ran a task later, and anything reading the focus in
  // between (a keypress, a test's next line) found it on <body>, where the
  // unmounted button had left it.
  useLayoutEffect(() => {
    const target = focusNext.current === 'withdraw' ? withdrawButton.current : focusNext.current === 'approve' ? approveButton.current : null
    focusNext.current = null
    target?.focus()
  }, [approved])

  const load = async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const result = await window.redlog.data.rawTranscriptPreview(planId)
      if (!live.current) return
      if (!result.ok) throw new Error(result.error)
      setSessions(result.sessions)
      setChosen(new Set())
    } catch (e) {
      if (live.current) setError(String((e as Error)?.message ?? e))
    } finally {
      if (live.current) setLoading(false)
    }
  }

  const toggleOpen = (): void => {
    const next = !open
    setOpen(next)
    if (next && sessions === null && !loading) void load()
  }

  const toggle = (path: string): void => setChosen((prev) => {
    const next = new Set(prev)
    if (next.has(path)) next.delete(path); else next.add(path)
    return next
  })

  const approve = async (): Promise<void> => {
    if (!sessions) return
    const files = sessions.filter((s) => chosen.has(s.path) && s.sha256).map((s) => ({ path: s.path, sha256: s.sha256! }))
    if (files.length === 0) return
    setAsking(true)
    setApproveError(null)
    try {
      const result = await window.redlog.data.approveRawTranscripts({ planId, files, locale })
      if (!live.current) return
      if (result.ok) {
        approvedRef.current = true
        focusNext.current = 'withdraw'
        setApproved(result.files.length)
      } else if (result.error !== 'canceled') setApproveError(result.error)
    } catch (e) {
      if (live.current) setApproveError(String((e as Error)?.message ?? e))
    } finally {
      if (live.current) setAsking(false)
    }
  }

  const withdraw = async (): Promise<void> => {
    await window.redlog.data.withdrawRawTranscripts(planId).catch(() => false)
    if (!live.current) return
    approvedRef.current = false
    focusNext.current = 'approve'
    setApproved(null)
  }

  const count = chosen.size
  const locked = approved !== null || asking || disabled
  return (
    <section data-testid="export-transcripts" className="px-3 py-1 text-xs border-t border-redlog-border mt-1">
      <Button type="button" size="compact" level="quiet" aria-expanded={open} aria-controls={contentId}
        data-testid="export-transcripts-toggle" onClick={toggleOpen}>
        {approved !== null ? t('export.transcripts.titleApproved', { count: approved }) : t('export.transcripts.title')}
      </Button>
      <div id={contentId} hidden={!open} aria-busy={loading}>
        {loading ? (
          <p role="status" className="py-2 text-redlog-text-faint">{t('export.transcripts.loading')}</p>
        ) : error ? (
          <div role="alert" data-testid="export-transcripts-error" className="py-2 text-redlog-danger">
            <span>{t(KNOWN_ERRORS.has(error) ? `export.transcripts.error.${error}` : 'export.transcripts.error.load')}</span>{' '}
            <Button size="compact" level="quiet" onClick={() => void load()}>{t('common.retry')}</Button>
          </div>
        ) : sessions && sessions.length === 0 ? (
          <p data-testid="export-transcripts-empty" className="py-2 text-redlog-text-faint">{t('export.transcripts.empty')}</p>
        ) : sessions ? (
          <>
            <ul className="max-h-96 overflow-auto" aria-label={t('export.transcripts.title')}>
              {sessions.map((s) => (
                <SessionRow key={s.path} session={s} checked={chosen.has(s.path)} locked={locked} onToggle={() => toggle(s.path)} t={t} />
              ))}
            </ul>
            {approveError && (
              <p role="alert" data-testid="export-transcripts-approve-error" className="py-1 text-redlog-danger">
                {t(KNOWN_ERRORS.has(approveError) ? `export.transcripts.error.${approveError}` : 'export.transcripts.error.approve')}{' '}
                {approveError === 'raw-transcripts-changed' && (
                  <Button size="compact" level="quiet" onClick={() => { setApproveError(null); void load() }}>{t('export.transcripts.reload')}</Button>
                )}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 py-1">
              {approved !== null ? (
                <>
                  <span role="status" data-testid="export-transcripts-approved" className="mr-auto text-redlog-text">{t('export.transcripts.approved', { count: approved })}</span>
                  <Button ref={withdrawButton} size="compact" level="secondary" data-testid="export-transcripts-withdraw" disabled={disabled} onClick={() => void withdraw()}>
                    {t('export.transcripts.withdraw')}
                  </Button>
                </>
              ) : (
                <Button ref={approveButton} size="compact" level="secondary" data-testid="export-transcripts-approve" aria-busy={asking}
                  disabled={count === 0 || asking || disabled} onClick={() => void approve()}>
                  {asking ? t('export.transcripts.asking') : t('export.transcripts.approve', { count })}
                </Button>
              )}
            </div>
          </>
        ) : null}
      </div>
    </section>
  )
}
