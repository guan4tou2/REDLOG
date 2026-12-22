import { FIELD_FOCUS_RING } from '../Button'
import { useId, useState } from 'react'
import { SectionLabel } from '../SectionLabel'
import { useI18n } from '../../i18n'
import { IconButton } from '../IconButton'
import { isComposing } from '../../lib/ime'
import { splitRejected } from '../../lib/scopeInput'

// The Wi-Fi-name toggle only means anything on macOS (where the SSID is gated
// behind Location Services). Windows/Linux read the SSID directly, so the
// control is hidden there.
export const isMacOS = (window as { redlog?: { platform?: string } }).redlog?.platform === 'darwin'
export const isWindows = (window as { redlog?: { platform?: string } }).redlog?.platform === 'win32'

export interface ConfigState {
  engagement: { id: string }
  operator: { id: string; name: string }
  network: { whitelist: string[]; blacklist: string[]; checkInterval: number; providers?: string[]; confirmations?: number; ipMode?: 'dns' | 'http' | 'auto'; offline?: boolean; showWifiName?: boolean; vpnAdapters?: Array<{ name: string; pattern: string; enabled: boolean }> }
  scope: { warnOnViolation?: boolean; targets: string[]; excludeTargets: string[]; scopeFile: string; personalDomains?: string[] }
  screenshot: { quality: number }
  fileWatcher?: { watchPaths?: string[]; ignorePatterns?: string[] }
  processMonitor?: { pollMs?: number; ignoreCommands?: string[] }
  connectionMonitor?: { pollMs?: number }
  // Optional capture packs (Spec 035); mirrors RedLogConfig['packs'].
  packs?: { hostMonitors?: boolean; windowsOutput?: boolean }
  // Per-member opt-outs inside a pack that is on. Absent means on: the pack
  // switch is the preset, this records where the operator departed from it.
  packMembers?: {
    processMonitor?: boolean
    connectionMonitor?: boolean
    fileWatcher?: boolean
    powershellTranscript?: boolean
  }
  browser?: {
    binary: string
    proxy: string
    cdpPort: number
    isolateProfile: boolean
    ignoreCertErrors: boolean
    startUrl: string
    extraArgs: string[]
  }
  httpCapture?: { port: number; listenHost?: string; routeTerminals?: boolean }
  // v0.7.7 U1: Settings > AI Agents surface for the built-in Claude Code
  // tailer. v0.8.0 will expand this into a list of installed tailer
  // plugins; the shape here (enabled + emitThinking) stays the "default"
  // per-plugin knob set going forward.
  agentTailer?: {
    sources?: Partial<Record<import('../../../../core/agent-capture-policy').AgentKind, import('../../../../core/agent-capture-policy').AgentCaptureSourceConfig>>
    emitThinking?: boolean
  }
  // Mirrors RedLogConfig['loot'] (Spec 032).
  loot?: { disabledRules?: string[] }
  // Mirrors RedLogConfig['retention'] (Spec 028). The Settings page edits the
  // size budgets (bytes; 0 = unbounded) and the logged-tier age.
  retention?: {
    loggedTier?: { keepDays?: number }
    casts?: { maxBytes?: number }
    screenshots?: { maxBytes?: number }
    httpBodies?: { maxBytes?: number }
  }
}

export interface ManualStep {
  /** RedLog's own steps: translated as `settings.hookStep.<id>`. */
  id?: string
  label: string
  command?: string
}

export interface HookInfo {
  platforms?: Array<'darwin' | 'linux' | 'win32'>
  id: string
  name: string
  description: string
  agentType: string
  installed: boolean
  available: boolean
  /** Listed dependencies not found on PATH, by name from the manifest. */
  missing?: string[]
  /** Set when a plugin capture's commands are withheld, and why. */
  stepsWithheld?: 'needs-consent' | 'hash-changed' | 'bundled-changed'
  installMethod: 'claude-settings' | 'shell-source' | 'powershell-profile' | 'manual'
  hookFile: string
  manualSteps?: ManualStep[]
  /** How to undo it. Computed in core for every hook and, until now, rendered
   *  by nothing — including the mitmproxy CA removal, which is the longest
   *  lived thing RedLog can leave on a machine. */
  removalSteps?: ManualStep[]
  /** Where this shell's rc files load a hook file RedLog no longer ships. */
  retiredLines?: Array<{ file: string; line: number }>
  /** Shipped with RedLog, rather than contributed by an installed plugin. */
  builtin?: boolean
  /** Contributed by a plugin that has been switched off. Still listed: these
   *  producers run outside RedLog, so switching them off here does not stop
   *  them, and a row that disappears reads as one that is not happening. */
  disabled?: boolean
  /** The steps are an extra, not a setup RedLog needs the operator to do. */
  stepsAreOptional?: boolean
}

export function FieldGroup({ title, children }: { title: React.ReactNode; children: React.ReactNode }): JSX.Element {
  return (
    <div className="space-y-2">
      <SectionLabel>{title}</SectionLabel>
      <div className="space-y-2">{children}</div>
    </div>
  )
}

// `hint` is the tooltip on a ⓘ beside the label, not a line of prose under the
// field. Four fields on the General page are labelled ID and 名稱, twice over,
// and the labels alone do not say which of them is stamped on every event and
// which is a display string -- so the operator cannot tell the evidence field
// from the cosmetic one sitting directly beneath it.
export function Field({ label, value, onChange, onBlur, onKeyDown, type = 'text', readOnly = false, hint, error, maxLength, status }: {
  label: string; value: string; onChange: (v: string) => void; onBlur?: () => void
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>
  type?: string; readOnly?: boolean; hint?: string; error?: string | null; maxLength?: number
  status?: React.ReactNode
}): JSX.Element {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  return (
    <div>
      <div className="flex items-center gap-1 mb-1">
        <label htmlFor={id} className="text-xs text-redlog-text-dim">{label}</label>
        {hint && (
          <span
            id={hintId}
            title={hint}
            aria-label={hint}
            tabIndex={0}
            className={`inline-grid place-items-center min-w-7 min-h-7 text-xs leading-none text-redlog-text-faint hover:text-redlog-text cursor-help rounded ${FIELD_FOCUS_RING}`}
          >&#9432;</span>
        )}
        {status && <span className="ml-auto">{status}</span>}
      </div>
      <input
        id={id}
        type={type}
        maxLength={maxLength}
        value={value}
        readOnly={readOnly}
        aria-describedby={[hint ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        // `cursor-not-allowed` on a read-only field was wrong twice over: it is
        // not disabled, and copying the value is the first thing anyone does
        // with it -- a bug report starts there.
        className={`${type === 'number' ? 'w-32 max-w-full tabular-nums' : 'w-full'} min-h-[var(--control-h)] bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs font-mono ${readOnly ? 'text-redlog-text-dim select-text cursor-text' : 'text-redlog-text'} ${FIELD_FOCUS_RING}`}
      />
      {error && <p id={errorId} role="alert" className="text-xs text-redlog-danger mt-1 [overflow-wrap:anywhere]">{error}</p>}
    </div>
  )
}

/** A whole-number field that commits when it is left or Enter is pressed, never
 *  per keystroke. While it is being edited it shows exactly what was typed --
 *  including nothing -- because a field that snaps to a default the moment it is
 *  emptied cannot be retyped. An entry that is not a whole number in range is
 *  not committed: the field says what is allowed and the last committed value
 *  stays in use. `pending` is shown while the typed text differs from it. */
export function NumberField({ label, value, min, max, onCommit, invalid, pending, resetKey }: {
  label: string; value: number; min: number; max?: number
  onCommit: (n: number) => void
  invalid: string
  pending?: string
  resetKey?: string
}): JSX.Element {
  const [draft, setDraft] = useState(String(value))
  const [error, setError] = useState<string | null>(null)
  // The committed value changing under the field (a reload, another window)
  // replaces the draft -- decided while rendering, not in an effect. An effect
  // runs after the paint, so a keystroke that arrived first was put back to the
  // saved value by it: React flushes a pending effect at the start of the next
  // render, after the keystroke's own update was already queued.
  const [shown, setShown] = useState({ value, resetKey })
  if (shown.value !== value || shown.resetKey !== resetKey) {
    setShown({ value, resetKey })
    setDraft(String(value))
    setError(null)
  }
  const commit = (): void => {
    const n = Number(draft)
    if (!/^\d+$/.test(draft) || !Number.isInteger(n) || n < min || (max !== undefined && n > max)) {
      setError(invalid)
      return
    }
    setError(null)
    setDraft(String(n))
    if (n !== value) onCommit(n)
  }
  return (
    <>
      <Field
        label={label}
        value={draft}
        onChange={(v) => { setDraft(v); setError(null) }}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }}
        error={error}
        type="number"
      />
      {pending && draft !== String(value) && !error && <p role="status" className="text-xs text-amber-400">{pending}</p>}
    </>
  )
}

export function ListField({ label, items, onChange, placeholder, parse, initialDraft = '', draft, onDraftChange, proseReportedByOwner }: {
  label: string; items: string[]; onChange: (items: string[]) => void; placeholder: string
  /** Spec 037 FR: a field that takes pasted scope splits the text on newline,
   *  comma or space, validates each entry against the scope evaluator, and
   *  shows the rejects inline. An entry the evaluator can never match --
   *  `10.0.0.0/33`, `host:8080`, a URL -- would be stored as a rule that
   *  silently never fires. Fields that are not scope leave this off and keep
   *  the one-entry-per-Enter behaviour. */
  initialDraft?: string
  /** Optional control of what is still in the box. A form that submits the
   *  list (the create-project card) reads the draft too, so text the operator
   *  typed and never added is not dropped on the floor. */
  draft?: string
  onDraftChange?: (draft: string) => void
  /** The owner is reporting the lines left in the box in a line of its own
   *  (the create card, once it has refused), so the field hides its notice for them. */
  proseReportedByOwner?: boolean
  parse?: (text: string) => { valid: string[]; invalid: string[]; prose?: string[] }
}): JSX.Element {
  const { t } = useI18n()
  const [localInput, setLocalInput] = useState(initialDraft)
  const input = draft ?? localInput
  const setInput = (v: string): void => { if (onDraftChange) onDraftChange(v); else setLocalInput(v) }
  const [rejected, setRejected] = useState<string[]>([])
  const [proseCount, setProseCount] = useState(0)
  const id = useId()
  const rejectedId = `${id}-rejected`
  const draftId = `${id}-draft`
  // The section says changes save automatically, and that is true of the list
  // -- not of what is still sitting in the box. A draft is only saved once it
  // is added, so say so while there is one. Not stacked on the rejection
  // message, which already says the same about the entries it names.
  const hasDraft = input.trim() !== '' && rejected.length === 0 && proseCount === 0
  const describedBy = [rejected.length > 0 ? rejectedId : null, hasDraft ? draftId : null]
    .filter((v): v is string => v !== null).join(' ') || undefined

  const addItem = (): void => {
    const trimmed = input.trim()
    if (!trimmed) return
    if (!parse) {
      if (!items.includes(trimmed)) {
        onChange([...items, trimmed])
        setInput('')
      }
      return
    }
    const { valid, invalid, prose = [] } = parse(trimmed)
    const added = valid.filter((entry) => !items.includes(entry))
    if (added.length > 0) onChange([...items, ...added])
    setRejected(invalid)
    setProseCount(prose.length)
    // Leave the rejects in the box, and only the rejects: the operator fixes
    // them where they typed them instead of retyping the whole paste. Lines
    // that read as text stay too, one per line, as they were written.
    setInput([...(invalid.length > 0 ? [invalid.join(' ')] : []), ...prose].join('\n'))
  }

  const { withPort: rejectedWithPort, other: rejectedOther } = splitRejected(rejected)
  return (
    <div>
      <label htmlFor={id} className="text-xs text-redlog-text-dim block mb-1">{label}</label>
      <div className="flex gap-1 mb-1">
        {/* A validating field takes a paste, and the requirement splits it on
            newlines -- which a single-line <input> sanitises away, gluing the
            last entry of one line to the first of the next. So it gets a
            textarea, and Enter stays a newline: ⌘/Ctrl+Enter or + commits. */}
        {parse ? (
          <textarea
            id={id}
            aria-invalid={rejected.length > 0 || undefined}
            aria-describedby={describedBy}
            rows={2}
            value={input}
            onChange={(e) => { setInput(e.target.value); setRejected([]); setProseCount(0) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isComposing(e)) { e.preventDefault(); addItem() } }}
            placeholder={placeholder}
            className={`flex-1 bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs text-redlog-text font-mono resize-y focus:border-red-500 ${FIELD_FOCUS_RING}`}
          />
        ) : (
          <input
            id={id}
            aria-invalid={rejected.length > 0 || undefined}
            aria-describedby={describedBy}
            value={input}
            onChange={(e) => { setInput(e.target.value); setRejected([]) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !isComposing(e)) addItem() }}
            placeholder={placeholder}
            className={`flex-1 bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs text-redlog-text font-mono focus:border-red-500 ${FIELD_FOCUS_RING}`}
          />
        )}
        <IconButton label={t('common.addItem')} onClick={addItem} className="px-2 py-1 bg-redlog-elevated text-redlog-text-dim text-xs hover:bg-redlog-elevated-hover">+</IconButton>
      </div>
      {rejected.length > 0 && (
        <p id={rejectedId} data-testid="list-field-rejected" role="alert" className="text-xs text-redlog-warn mb-1 font-mono">
          {rejectedOther.length > 0 && t('settings.scopeRejected', { entries: rejectedOther.join(', ') })}
          {rejectedOther.length > 0 && rejectedWithPort.length > 0 && ' '}
          {rejectedWithPort.length > 0 && t('settings.scopeRejectedPort', { entries: rejectedWithPort.join(', ') })}
        </p>
      )}
      {proseCount > 0 && !proseReportedByOwner && (
        <p data-testid="list-field-prose" role="status" className="text-xs text-redlog-warn mb-1">
          {t('settings.scopeProse', { count: proseCount })}
        </p>
      )}
      {hasDraft && (
        <p id={draftId} data-testid="list-field-draft" className="text-xs text-redlog-text-faint mb-1">
          {t(parse ? 'settings.listDraftHintMulti' : 'settings.listDraftHint')}
        </p>
      )}
      {items.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {items.map((item, i) => (
            <span key={i} className="inline-flex items-center gap-1 bg-redlog-elevated text-redlog-text text-xs font-mono px-2 py-0.5 rounded">
              {item}
              <IconButton label={t('common.removeItem', { item })} onClick={() => onChange(items.filter((_, j) => j !== i))} className="text-redlog-text-dim hover:text-red-400">&times;</IconButton>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
