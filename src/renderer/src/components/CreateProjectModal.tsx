import { useEffect, useId, useRef, useState } from 'react'
import { ChevronRight, Upload, X } from 'lucide-react'
import { LocalPath } from './LocalPath'
import { useI18n } from '../i18n'
import { toast } from './Toast'
import { Button, FIELD_FOCUS_RING } from './Button'
import { IconButton } from './IconButton'
import { Modal } from './Modal'
import { ListField } from './settings/SettingsShared'
import { parseScopeInput } from '../lib/scopeInput'
import { isComposing } from '../lib/ime'
import { PROJECT_NAME_MAX } from '../../../core/project-name'
import { profileSummary, profileToInitialConfig, type ImportedProfile, type ProfileFailure } from '../../../core/profile-import'

type Translate = (key: string, vars?: Record<string, string | number>) => string

type Inheritable = { projectName: string; excludeTargets: string[]; personalDomains: string[] }

const unionList = (a: string[] | undefined, b: string[]): string[] => [...(a ?? []), ...b.filter((x) => !(a ?? []).includes(x))]

/** The initial config with what the last project lends added to it: its
 *  exclusions and personal domains, after whatever was typed or imported. */
function withLent<C extends { scope?: { excludeTargets?: string[]; personalDomains?: string[] } }>(config: C | undefined, lent: Inheritable | null): C | undefined {
  if (!lent) return config
  return {
    ...config,
    scope: {
      ...config?.scope,
      excludeTargets: unionList(config?.scope?.excludeTargets, lent.excludeTargets),
      personalDomains: unionList(config?.scope?.personalDomains, lent.personalDomains)
    }
  } as C
}

const TOOL_NAME = { burp: 'Burp Suite', caido: 'Caido' } as const

function describeFailure(f: ProfileFailure, t: Translate): string {
  switch (f.code) {
    case 'read': return t('project.importFailedRead', { detail: f.detail })
    case 'parse': return t('project.importFailedParse', { detail: f.detail })
    case 'empty': return t('project.importFailedEmpty')
    case 'version': return f.found === null ? t('project.importFailedVersionMissing') : t('project.importFailedVersion', { found: f.found })
    case 'unknown': return t('project.importFailedUnknown', { fields: f.fields.join(', ') })
    case 'shape': return t('project.importFailedShape', { field: f.field, expected: t(`project.expect.${f.expected}`) })
    case 'unconvertible': return t('project.importFailedUnconvertible', { tool: TOOL_NAME[f.format], entries: f.skipped.join(', ') })
    case 'presets': return t('project.importFailedPresets', { count: f.count })
  }
}

/** Entries still sitting in a scope box when the form is submitted. Valid ones
 *  are taken as if "+" had been pressed; any invalid one stops the create and
 *  is named, because silently dropping it would create a project without a
 *  target the operator typed. A line that reads as text stops it the same way
 *  and stays in the box (`left` is what the box keeps). */
function takeResidual(items: string[], draft: string): { items: string[]; invalid: string[]; prose: string[]; left: string } {
  if (!draft.trim()) return { items, invalid: [], prose: [], left: '' }
  const { valid, invalid, prose } = parseScopeInput(draft)
  const left = [...(invalid.length > 0 ? [invalid.join(' ')] : []), ...prose].join('\n')
  return { items: [...items, ...valid.filter((v) => !items.includes(v))], invalid, prose, left }
}

/** Stitch 01: the create-project dialog. Title bar with a close control, a
 *  body that scrolls, and a footer that stays put. The project's own folder
 *  name is chosen by RedLog, so the dialog shows where projects live rather
 *  than a guessed path. */
export function CreateProjectModal({ open, onClose, onCreated, root, inherit = null }: {
  open: boolean
  onClose: () => void
  onCreated: (project: { id: string; name: string }) => void
  /** The directory projects are created in; null while unknown. */
  root: string | null
  /** #175: what the project opened last can lend this one; null for the
   *  first project, or when it has nothing to lend. */
  inherit?: Inheritable | null
}): JSX.Element {
  const { t } = useI18n()
  const titleId = useId()
  const nameInput = useRef<HTMLInputElement | null>(null)
  const [name, setName] = useState('')
  const [nameMissing, setNameMissing] = useState(false)
  const [createError, setCreateError] = useState('')
  const [creating, setCreating] = useState(false)
  const createPending = useRef(false)
  const [importing, setImporting] = useState(false)
  const importPending = useRef(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  // Off until asked for: an exclusion hides a host's events and drops them
  // on export, so one carried into an engagement where that host is in
  // scope must be something the operator chose.
  const [inheritOn, setInheritOn] = useState(false)
  // The safe/exposed IPs and the violation warning are owned by Settings; the
  // form holds them only when a profile was imported (#297). Targets typed
  // here are added to what the profile carries — importing never discards
  // what was typed (#588).
  const [imported, setImported] = useState<ImportedProfile | null>(null)
  const [importFailure, setImportFailure] = useState<ProfileFailure | null>(null)
  const [targets, setTargets] = useState<string[]>([])
  const [excludes, setExcludes] = useState<string[]>([])
  const [targetDraft, setTargetDraft] = useState('')
  const [excludeDraft, setExcludeDraft] = useState('')
  const [residualInvalid, setResidualInvalid] = useState<string[]>([])
  const [residualProse, setResidualProse] = useState(0)

  // A draft survives closing the dialog (Escape, Cancel, ×): what was typed is
  // still there when it is opened again, as before the dialog had a title bar.
  // Only the "name missing" prompt starts over.
  useEffect(() => { if (open) setNameMissing(false) }, [open])

  const busy = creating || importing
  const close = (): void => { if (!busy) onClose() }

  async function handleCreate(): Promise<void> {
    const trimmed = name.trim()
    if (createPending.current || importPending.current) return
    if (!trimmed) { setNameMissing(true); nameInput.current?.focus(); return }
    const tgt = takeResidual(targets, targetDraft)
    const exc = takeResidual(excludes, excludeDraft)
    const invalid = [...tgt.invalid, ...exc.invalid]
    const prose = tgt.prose.length + exc.prose.length
    if (invalid.length > 0 || prose > 0) {
      setTargets(tgt.items); setExcludes(exc.items)
      setTargetDraft(tgt.left); setExcludeDraft(exc.left)
      setResidualInvalid(invalid)
      setResidualProse(prose)
      setAdvancedOpen(true)
      return
    }
    setResidualInvalid([])
    setResidualProse(0)
    setCreateError('')
    createPending.current = true
    setCreating(true)
    try {
      const fromProfile = imported ? profileToInitialConfig(imported) : undefined
      // Typed entries are sent only when there are some: an empty card stays
      // "not decided yet", not an empty scope the operator chose.
      const typed = tgt.items.length > 0 || exc.items.length > 0
      const union = (a: string[] | undefined, b: string[]): string[] => [...(a ?? []), ...b.filter((x) => !(a ?? []).includes(x))]
      const initialConfig = typed
        ? {
            ...fromProfile,
            scope: {
              ...fromProfile?.scope,
              targets: union(fromProfile?.scope.targets, tgt.items),
              excludeTargets: union(fromProfile?.scope.excludeTargets, exc.items)
            }
          }
        : fromProfile
      const project = await window.redlog.project.create(trimmed, withLent(initialConfig, inheritOn ? inherit : null))
      onCreated({ id: project.id, name: project.name })
    } catch (e) {
      setCreateError(String((e as Error)?.message ?? e))
      createPending.current = false
      setCreating(false)
      toast(t('project.openFailedTitle'), { type: 'error', why: t('project.openFailedWhy'), detail: String((e as Error)?.message ?? e) })
    }
  }

  async function handleImportProfile(): Promise<void> {
    if (importPending.current || createPending.current) return
    importPending.current = true
    setImporting(true)
    try {
      const result = await window.redlog.config.importProfile()
      if (result.status === 'cancelled') return
      if (result.status === 'failed') { setImportFailure(result.failure); return }
      // Replace, never layer: what the file leaves out is the default.
      setImportFailure(null)
      setImported(result.profile)
      toast(t('toast.profileImported'), 'success')
    } catch (e) {
      setImportFailure({ code: 'read', detail: String((e as Error)?.message ?? e) })
    } finally {
      importPending.current = false
      setImporting(false)
    }
  }

  const appliedText = imported
    ? profileSummary(imported).map((p) => t(p.key, { count: p.count })).join(' · ') || t('project.appliedNothing')
    : null
  const failureText = importFailure ? describeFailure(importFailure, t) : null
  const ruleCount = targets.length + (imported ? profileToInitialConfig(imported).scope.targets.length : 0)
  const summary = ruleCount > 0 ? t('project.advancedSet', { count: ruleCount }) : t('project.scope.unset')

  return (
    <Modal open={open} onClose={close} label={t('project.newTitle')} initialFocus={nameInput}
      panelClassName="w-full max-w-xl m-4 flex max-h-[calc(92vh/var(--app-zoom,0.9))] flex-col rounded-xl border border-redlog-border-subtle bg-redlog-surface shadow-2xl">
      <form data-testid="create-project-form" onSubmit={(e) => { e.preventDefault(); void handleCreate() }} className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-redlog-border-subtle px-6 py-4">
          <h2 id={titleId} className="text-sm font-semibold tracking-wider text-redlog-text">{t('project.newTitle')}</h2>
          <IconButton label={t('common.close')} data-testid="create-project-close" disabled={busy} onClick={close}
            className="p-1 text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text">
            <X size={18} aria-hidden />
          </IconButton>
        </div>

        <div data-testid="create-project-body" className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5 text-xs">
          <label className="block text-xs font-medium text-redlog-text">
            {t('project.name')} <span aria-hidden className="text-redlog-accent">*</span>
            <input ref={nameInput} maxLength={PROJECT_NAME_MAX} aria-required aria-invalid={nameMissing || undefined}
              aria-describedby={nameMissing ? `${titleId}-name-error` : undefined} value={name} disabled={busy}
              onChange={(e) => { setName(e.target.value); if (e.target.value.trim()) setNameMissing(false) }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !isComposing(e)) { e.preventDefault(); void handleCreate() } }}
              placeholder={t('project.placeholder')}
              className={`mt-1.5 block w-full rounded-lg border border-redlog-border bg-redlog-bg px-3.5 py-2 font-mono text-xs text-redlog-text ${FIELD_FOCUS_RING}`} />
          </label>
          {nameMissing && <p id={`${titleId}-name-error`} role="alert" data-testid="create-project-name-missing" className="-mt-3 text-xs text-redlog-danger">{t('project.nameRequired')}</p>}

          {root && <LocalPath path={root} t={t} testId="create-project-root" />}

          {inherit && (
            <label data-testid="create-project-inherit" className="flex items-start gap-2.5 rounded-lg border border-redlog-border px-3.5 py-3 text-xs text-redlog-text">
              <input type="checkbox" checked={inheritOn} disabled={busy} onChange={(e) => setInheritOn(e.target.checked)}
                className={`mt-0.5 ${FIELD_FOCUS_RING}`} />
              <span className="space-y-1">
                <span className="block">{t('project.inherit', { project: inherit.projectName })}</span>
                <span data-testid="create-project-inherit-detail" className="block text-redlog-text-dim">
                  {t('project.inheritDetail', { excluded: inherit.excludeTargets.length, personal: inherit.personalDomains.length })}
                </span>
              </span>
            </label>
          )}

          <div className="rounded-lg border border-redlog-border bg-redlog-elevated/40">
            <button type="button" data-testid="create-project-advanced" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((v) => !v)}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-3.5 py-3 text-left hover:bg-redlog-elevated ${FIELD_FOCUS_RING}`}>
              <span className="flex items-center gap-2 text-xs font-semibold text-redlog-text">
                <ChevronRight size={14} aria-hidden className={`transition-transform ${advancedOpen ? 'rotate-90' : ''}`} />
                {t('project.advanced')}
              </span>
              <span data-testid="create-project-advanced-summary" className="rounded border border-redlog-border bg-redlog-elevated px-2 py-0.5 font-mono text-xs text-redlog-text-dim">{summary}</span>
            </button>
            {advancedOpen && (
              <div className="space-y-5 border-t border-redlog-border bg-redlog-surface p-4">
                <p className="rounded border border-redlog-border-subtle bg-redlog-bg p-2.5 text-xs leading-relaxed text-redlog-text-dim">{t('project.scopeNotBlocking')}</p>
                <ListField label={t('project.targetsLabel')} items={targets} onChange={setTargets} placeholder={t('settings.targetsPlaceholder')} parse={parseScopeInput}
                  draft={targetDraft} onDraftChange={(d) => { setTargetDraft(d); setResidualProse(0); setResidualInvalid([]) }} proseReportedByOwner={residualProse > 0} />
                <ListField label={t('project.excludeLabel')} items={excludes} onChange={setExcludes} placeholder={t('settings.excludePlaceholder')} parse={parseScopeInput}
                  draft={excludeDraft} onDraftChange={(d) => { setExcludeDraft(d); setResidualProse(0); setResidualInvalid([]) }} proseReportedByOwner={residualProse > 0} />
                {residualProse > 0 && (
                  <p role="alert" data-testid="create-project-residual-prose" className="text-xs text-redlog-danger">{t('project.residualProse', { count: residualProse })}</p>
                )}
                {residualInvalid.length > 0 && (
                  <p role="alert" data-testid="create-project-residual" className="text-xs text-redlog-danger">{t('project.residualInvalid', { entries: residualInvalid.join(' ') })}</p>
                )}
                <div className="border-t border-redlog-border-subtle pt-2">
                  <div className="relative my-2 flex items-center justify-center">
                    <span className="absolute inset-x-0 h-px bg-redlog-border" />
                    <span className="relative bg-redlog-surface px-3 text-xs text-redlog-text-faint">{t('project.or')}</span>
                  </div>
                  <button type="button" disabled={busy} onClick={() => void handleImportProfile()}
                    className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-redlog-border py-2 text-xs text-redlog-text-dim hover:border-redlog-text-faint hover:text-redlog-text disabled:opacity-50">
                    <Upload size={14} aria-hidden />{t('project.importProfile')}
                  </button>
                  {appliedText && <div className="mt-2 flex items-center gap-2"><p data-testid="profile-applied" className="text-xs text-redlog-text-dim">{appliedText}</p>
                    <Button type="button" level="quiet" disabled={busy} onClick={() => { setImported(null); setImportFailure(null) }}>{t('project.clearImported')}</Button></div>}
                  {imported?.source && (
                    <div data-testid="profile-source" className="mt-2 space-y-1 text-xs text-redlog-text-dim">
                      <p>{t('project.importedFrom', { tool: TOOL_NAME[imported.source.format] })}</p>
                      {imported.source.narrowed > 0 && <p data-testid="profile-source-narrowed">{t('project.importedNarrowed', { count: imported.source.narrowed })}</p>}
                      {imported.source.skipped.length > 0 && (
                        <p data-testid="profile-source-skipped" className="break-all text-redlog-warn">{t('project.importedSkipped', { count: imported.source.skipped.length, entries: imported.source.skipped.join(', ') })}</p>
                      )}
                    </div>
                  )}
                  {failureText && <p role="alert" data-testid="profile-error" className="mt-2 text-xs text-redlog-danger">{failureText}</p>}
                </div>
              </div>
            )}
          </div>
          {createError && <p role="alert" className="text-xs text-redlog-danger">{createError}</p>}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-3 border-t border-redlog-border-subtle bg-redlog-elevated/40 px-6 py-3.5">
          <Button type="button" level="secondary" disabled={busy} onClick={close}>{t('common.cancel')}</Button>
          <Button level="primary" type="submit" data-testid="create-project-submit" disabled={busy}>{t('project.create')}</Button>
        </div>
      </form>
    </Modal>
  )
}
