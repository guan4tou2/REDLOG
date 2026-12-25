import { X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { diffConfig } from '../../../core/config-patch'
import { applyScopeImport, planScopeImport, type ForeignScope } from '../../../core/scope-import'
import { useI18n } from '../i18n'
import { isComposing } from '../lib/ime'
import { useProjectReadOnly } from '../lib/shellStore'
import { isProseLine, parseScopeInput, splitRejected } from '../lib/scopeInput'
import { Button, FIELD_FOCUS_RING } from './Button'
import { IconButton } from './IconButton'
import { ScopeImportPreview, describeScopeImportFailure } from './ScopeImportPreview'

/** The declared rules as one read returned them. `absent` says which list the
 *  file did not have at all: a save's `base` must say so, or main sees `[]`
 *  where the file had nothing and refuses the write. */
export interface ScopeRulesRead {
  allow: string[]
  exclude: string[]
  configured: boolean
  projectId?: string
  absent: { allow: boolean; exclude: boolean }
}

interface Lists { allow: string[]; exclude: string[] }

/** How many rules the card shows before it offers the rest. */
const RULES_SHOWN = 6

type Saved = { ok: true; after: Lists } | { ok: false }

/** One `config.patch` of the two lists, each carrying the value this page last
 *  read (Settings' path): a write from elsewhere since then is refused, not
 *  overwritten. Announces the save the way Settings does, also when refused,
 *  so every reader of the rules reads them again. */
async function saveLists(
  from: { allow: string[] | undefined; exclude: string[] | undefined },
  to: Lists,
  projectId: string | undefined
): Promise<Saved> {
  const ops = diffConfig({ scope: { targets: from.allow, excludeTargets: from.exclude } }, { scope: { targets: to.allow, excludeTargets: to.exclude } })
  if (ops.length === 0) return { ok: true, after: to }
  let res: Awaited<ReturnType<Window['redlog']['config']['patch']>>
  try {
    res = await window.redlog.config.patch({ ops, ...(projectId ? { expectProjectId: projectId } : {}) })
  } catch {
    return { ok: false }
  }
  window.dispatchEvent(new CustomEvent('redlog:config-saved', { detail: { source: 'targets-scope' } }))
  if (!res.ok) return { ok: false }
  const scope = (res.config as { scope?: { targets?: string[]; excludeTargets?: string[] } } | null)?.scope
  return { ok: true, after: { allow: scope?.targets ?? to.allow, exclude: scope?.excludeTargets ?? to.exclude } }
}

/** Pasted text into the two lists. An entry that begins with "!" is an
 *  exclusion; the rest is parsed as Settings parses it. The rejects keep
 *  their "!" so the operator fixes them where they typed them. */
function splitEntries(text: string): { allow: string[]; exclude: string[]; invalid: string[]; prose: string[] } {
  const lines = text.split(/\r?\n/)
  const prose = lines.filter(isProseLine)
  const tokens = lines.filter((l) => !isProseLine(l)).join('\n').split(/[\s,]+/).filter(Boolean)
  const plain = tokens.filter((e) => !e.startsWith('!'))
  const bang = tokens.filter((e) => e.startsWith('!')).map((e) => e.slice(1))
  const a = parseScopeInput(plain.join(' '))
  const x = parseScopeInput(bang.join(' '))
  return { allow: a.valid, exclude: x.valid, invalid: [...a.invalid, ...x.invalid.map((e) => `!${e}`)], prose }
}

type Note =
  | { kind: 'added'; count: number; undo: { before: Lists; after: Lists } }
  | { kind: 'importFailed'; text: string }
  | { kind: 'removed'; rule: string; undo: { before: Lists; after: Lists } }
  | { kind: 'notSaved' }

/** The rules, each removable, and the one field that adds more. Module scope:
 *  declared inside TargetsScopeHeader it would remount on every render and
 *  lose the field's text. */
export function ScopeRulesEditor({ rules }: { rules: ScopeRulesRead }): JSX.Element {
  const { t } = useI18n()
  // Read-only: the field, the import and every remove stay in place,
  // disabled, with the reason (§10.2). Main refuses the write regardless.
  const readOnly = useProjectReadOnly()
  const why = readOnly ? t('shell.readOnlyBlocked') : undefined
  const [draft, setDraft] = useState('')
  const [rejected, setRejected] = useState<string[]>([])
  const [proseCount, setProseCount] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note | null>(null)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const id = useId()
  const rejectedId = `${id}-rejected`
  // #176: a Burp or Caido scope read from a file, waiting for the operator to
  // confirm it. The plan is worked out against the rules as they are now, so a
  // save from elsewhere while it is open is not undone by confirming.
  const [foreign, setForeign] = useState<ForeignScope | null>(null)
  const [picking, setPicking] = useState(false)
  const plan = useMemo(() => (foreign ? planScopeImport(foreign, { targets: rules.allow, excludeTargets: rules.exclude }) : null), [foreign, rules.allow, rules.exclude])

  const all = [
    ...rules.allow.map((rule) => ({ rule, kind: 'allow' as const })),
    ...rules.exclude.map((rule) => ({ rule, kind: 'exclude' as const }))
  ]
  const hidden = all.length > RULES_SHOWN
  const shown = hidden && !expanded ? all.slice(0, RULES_SHOWN) : all
  const current: Lists = { allow: rules.allow, exclude: rules.exclude }
  const raw = { allow: rules.absent.allow ? undefined : rules.allow, exclude: rules.absent.exclude ? undefined : rules.exclude }

  const write = async (from: typeof raw, to: Lists): Promise<Saved> => {
    setBusy(true)
    try { return await saveLists(from, to, rules.projectId) } finally { if (live.current) setBusy(false) }
  }

  const add = async (): Promise<void> => {
    if (busy || !draft.trim()) return
    const parsed = splitEntries(draft)
    const allow = parsed.allow.filter((e) => !rules.allow.includes(e))
    const exclude = parsed.exclude.filter((e) => !rules.exclude.includes(e))
    const count = allow.length + exclude.length
    const left = [...(parsed.invalid.length > 0 ? [parsed.invalid.join(' ')] : []), ...parsed.prose].join('\n')
    if (count === 0) { setDraft(left); setRejected(parsed.invalid); setProseCount(parsed.prose.length); return }
    const after = { allow: [...rules.allow, ...allow], exclude: [...rules.exclude, ...exclude] }
    const saved = await write(raw, after)
    if (!live.current) return
    if (!saved.ok) { setRejected([]); setProseCount(0); setNote({ kind: 'notSaved' }); return }
    // The rejects stay in the box, and the lines that read as text; nothing else.
    setDraft(left)
    setRejected(parsed.invalid)
    setProseCount(parsed.prose.length)
    setNote({ kind: 'added', count, undo: { before: current, after: saved.after } })
  }

  const remove = async (rule: string, kind: 'allow' | 'exclude'): Promise<void> => {
    if (busy) return
    const after = { ...current, [kind]: current[kind].filter((r) => r !== rule) }
    const saved = await write(raw, after)
    if (!live.current) return
    setNote(saved.ok ? { kind: 'removed', rule, undo: { before: current, after: saved.after } } : { kind: 'notSaved' })
  }

  const undo = async (u: { before: Lists; after: Lists }): Promise<void> => {
    if (busy) return
    const saved = await write(u.after, u.before)
    if (!live.current) return
    setNote(saved.ok ? null : { kind: 'notSaved' })
  }

  const pickFile = async (): Promise<void> => {
    if (busy || picking) return
    setPicking(true)
    try {
      const r = await window.redlog.config.importProfile({ scopeOnly: true })
      if (!live.current || r.status === 'cancelled') return
      if (r.status === 'failed') { setForeign(null); setNote({ kind: 'importFailed', text: describeScopeImportFailure(r.failure, t) }); return }
      if (!r.profile.source) { setNote({ kind: 'importFailed', text: describeScopeImportFailure({ code: 'notScope' }, t) }); return }
      setNote(null)
      setForeign(r.profile.source)
    } catch (e) {
      if (live.current) setNote({ kind: 'importFailed', text: describeScopeImportFailure({ code: 'read', detail: String((e as Error)?.message ?? e) }, t) })
    } finally {
      if (live.current) setPicking(false)
    }
  }

  const confirmImport = async (): Promise<void> => {
    if (busy || !plan) return
    const next = applyScopeImport(plan, { targets: current.allow, excludeTargets: current.exclude })
    const count = plan.addTargets.length + plan.addExcludes.length
    const saved = await write(raw, { allow: next.targets, exclude: next.excludeTargets })
    if (!live.current) return
    setForeign(null)
    setNote(saved.ok ? { kind: 'added', count, undo: { before: current, after: saved.after } } : { kind: 'notSaved' })
  }

  const { withPort: rejectedWithPort, other: rejectedOther } = splitRejected(rejected)
  return <>
    {all.length > 0 && <ul className="mt-1.5 grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-x-4 gap-y-0.5 font-mono text-xs">
      {shown.map(({ rule, kind }) => (
        <li key={`${kind}:${rule}`} data-testid="scope-rule" data-kind={kind} data-rule={rule} className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
          {kind === 'exclude' && <span aria-hidden="true" className="text-redlog-warn">!</span>}
          <span title={rule} className={`min-w-0 overflow-hidden text-ellipsis ${kind === 'exclude' ? 'text-redlog-text-dim' : 'text-redlog-text'}`}>{rule}</span>
          {kind === 'exclude' && <span className="font-sans text-redlog-text-faint">{t('targetsScope.exclude')}</span>}
          <IconButton label={t('common.removeItem', { item: rule })} disabled={busy || readOnly} onClick={() => { void remove(rule, kind) }}
            className="ml-auto shrink-0 text-redlog-text-faint hover:text-redlog-text disabled:opacity-40">
            <X size={14} strokeWidth={1.5} aria-hidden />
          </IconButton>
        </li>
      ))}
    </ul>}
    {hidden && <Button size="compact" level="quiet" data-testid="scope-rules-more" className="mt-1.5" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? t('targetsScope.showFewer') : t('targetsScope.showAll', { count: all.length })}
    </Button>}
    {/* A textarea, not an input: a single-line input strips the newlines of a
        pasted list and glues its entries together. Enter adds; Shift+Enter is
        a newline. */}
    <textarea
      aria-label={t('targetsScope.addPlaceholder')}
      placeholder={t('targetsScope.addPlaceholder')}
      data-testid="scope-rules-input"
      aria-invalid={rejected.length > 0 || undefined}
      aria-describedby={rejected.length > 0 ? rejectedId : undefined}
      rows={1}
      disabled={readOnly}
      title={why}
      readOnly={busy}
      value={draft}
      onChange={(e) => { setDraft(e.target.value); setRejected([]); setProseCount(0) }}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !isComposing(e)) { e.preventDefault(); void add() } }}
      className={`mt-2 block w-full resize-y rounded border border-redlog-border bg-redlog-bg px-2 py-1 font-mono text-xs text-redlog-text placeholder:text-redlog-text-faint disabled:cursor-not-allowed disabled:opacity-40 ${FIELD_FOCUS_RING}`}
    />
    {rejected.length > 0 && <p id={rejectedId} data-testid="list-field-rejected" role="alert" className="mt-1 font-mono text-xs text-redlog-warn">
      {rejectedOther.length > 0 && t('settings.scopeRejected', { entries: rejectedOther.join(', ') })}
      {rejectedOther.length > 0 && rejectedWithPort.length > 0 && ' '}
      {rejectedWithPort.length > 0 && t('settings.scopeRejectedPort', { entries: rejectedWithPort.join(', ') })}
    </p>}
    {proseCount > 0 && <p data-testid="list-field-prose" role="status" className="mt-1 text-xs text-redlog-warn">
      {t('settings.scopeProse', { count: proseCount })}
    </p>}
    {!plan && <Button size="compact" level="quiet" data-testid="scope-import" className="mt-2" disabled={busy || picking || readOnly} title={why} onClick={() => { void pickFile() }}>
      {t(picking ? 'scopeImport.reading' : 'scopeImport.button')}
    </Button>}
    {plan && <ScopeImportPreview plan={plan} busy={busy} t={t} onConfirm={() => { void confirmImport() }} onCancel={() => setForeign(null)} />}
    {note && <p data-testid="scope-rules-note" role={note.kind === 'notSaved' || note.kind === 'importFailed' ? 'alert' : 'status'}
      className={`mt-1 flex flex-wrap items-center gap-2 text-xs ${note.kind === 'notSaved' ? 'text-redlog-warn' : note.kind === 'importFailed' ? 'text-redlog-danger' : 'text-redlog-text-dim'}`}>
      {note.kind === 'added' && t('targetsScope.added', { count: note.count })}
      {note.kind === 'removed' && t('targetsScope.removed', { rule: note.rule })}
      {note.kind === 'notSaved' && t('targetsScope.notSaved')}
      {note.kind === 'importFailed' && note.text}
      {(note.kind === 'added' || note.kind === 'removed') && <Button size="compact" level="quiet" data-testid="scope-rules-undo" disabled={busy || readOnly} onClick={() => { void undo(note.undo) }}>{t('toast.undo')}</Button>}
    </p>}
  </>
}
