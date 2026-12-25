import { useEffect, useRef } from 'react'
import type { ProfileFailure } from '../../../core/profile-import'
import type { RefusedRule, ScopeImportPlan } from '../../../core/scope-import'
import { Button, FIELD_FOCUS_RING } from './Button'

type Translate = (key: string, vars?: Record<string, string | number>) => string

export const TOOL_NAME = { burp: 'Burp Suite', caido: 'Caido' } as const

/** Rows a list shows before it says how many more there are. */
const SHOWN = 50

/** One sentence for a failed import, shared by the create card and the
 *  Targets page. */
export function describeImportFailure(f: ProfileFailure, t: Translate): string {
  switch (f.code) {
    case 'read': return t('project.importFailedRead', { detail: f.detail })
    case 'parse': return t('project.importFailedParse', { detail: f.detail })
    case 'empty': return t('project.importFailedEmpty')
    case 'version': return f.found === null ? t('project.importFailedVersionMissing') : t('project.importFailedVersion', { found: f.found })
    case 'unknown': return t('project.importFailedUnknown', { fields: f.fields.join(', ') })
    case 'shape': return t('project.importFailedShape', { field: f.field, expected: t(`project.expect.${f.expected}`) })
    case 'presets': return t('project.importFailedPresets', { count: f.count })
    case 'tooLarge': return t('scopeImport.tooLarge', { size: Math.round(f.limit / (1024 * 1024)) })
    case 'notScope': return t('scopeImport.notScope')
  }
}

/** The same failures, worded for the Targets page (#176): there the file is a
 *  Burp or Caido scope and what is kept is the scope rules, not a profile. */
export function describeScopeImportFailure(f: ProfileFailure, t: Translate): string {
  switch (f.code) {
    case 'read': return t('scopeImport.failed.read', { detail: f.detail })
    case 'parse': return t('scopeImport.failed.parse', { detail: f.detail })
    case 'empty': return t('scopeImport.failed.empty')
    case 'presets': return t('scopeImport.failed.presets', { count: f.count })
    case 'version': case 'unknown': case 'shape': return t('scopeImport.failed.notForeign')
    case 'tooLarge': return t('scopeImport.failed.tooLarge', { size: Math.round(f.limit / (1024 * 1024)) })
    case 'notScope': return t('scopeImport.notScope')
  }
}

function Entries({ label, entries, testId, t }: { label: string; entries: string[]; testId: string; t: Translate }): JSX.Element | null {
  if (entries.length === 0) return null
  return <div data-testid={testId}>
    <h3 className="text-xs font-medium text-redlog-text">{label} <span className="font-mono text-redlog-text-dim">{entries.length}</span></h3>
    <ul className="mt-1 grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-x-4 gap-y-0.5 font-mono text-xs text-redlog-text">
      {entries.slice(0, SHOWN).map((e) => <li key={e} title={e} className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{e}</li>)}
    </ul>
    {entries.length > SHOWN && <p className="mt-1 text-xs text-redlog-text-dim">{t('scopeImport.more', { count: entries.length - SHOWN })}</p>}
  </div>
}

export function RefusedRules({ rules, t, heading = true }: { rules: RefusedRule[]; t: Translate; heading?: boolean }): JSX.Element | null {
  if (rules.length === 0) return null
  return <div data-testid="scope-import-refused">
    {heading && <h3 className="text-xs font-medium text-redlog-text">{t('scopeImport.refused')} <span className="font-mono text-redlog-text-dim">{rules.length}</span></h3>}
    <ul className="mt-1 space-y-1 text-xs">
      {rules.slice(0, SHOWN).map((r, i) => (
        <li key={i} data-testid="scope-import-refused-rule" data-reason={r.reason} className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4">
          <span title={r.rule} className="min-w-0 break-all font-mono text-redlog-text">
            {r.list === 'exclude' && <span className="text-redlog-warn">!</span>}{r.rule}
          </span>
          <span className="min-w-0 text-redlog-text-dim">{t(`scopeImport.reason.${r.reason}`)}</span>
        </li>
      ))}
    </ul>
    {rules.length > SHOWN && <p className="mt-1 text-xs text-redlog-text-dim">{t('scopeImport.more', { count: rules.length - SHOWN })}</p>}
  </div>
}

/** What an import would add, what it would not and why, and the one button
 *  that adds it. Nothing is written until that button is pressed. */
export function ScopeImportPreview({ plan, busy, onConfirm, onCancel, t }: {
  plan: ScopeImportPlan
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
  t: Translate
}): JSX.Element {
  const count = plan.addTargets.length + plan.addExcludes.length
  // The button that opened it can sit at the bottom of a scrolled dialog.
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => { ref.current?.scrollIntoView?.({ block: 'nearest' }) }, [])
  return <section ref={ref} data-testid="scope-import-preview" aria-label={t('scopeImport.from', { tool: TOOL_NAME[plan.format] })}
    className="mt-2 space-y-3 rounded-lg border border-redlog-border bg-redlog-bg p-3">
    <h3 className="text-xs font-medium text-redlog-text">{t('scopeImport.from', { tool: TOOL_NAME[plan.format] })}</h3>
    {/* The page header holds this card and does not scroll, so a long file
        scrolls here and the buttons stay in view. Focusable for the keyboard. */}
    <div data-testid="scope-import-lists" role="group" tabIndex={0} aria-label={t('scopeImport.from', { tool: TOOL_NAME[plan.format] })}
      className={`max-h-[min(18rem,30vh)] space-y-3 overflow-y-auto pr-1 ${FIELD_FOCUS_RING}`}>
    <Entries label={t('scopeImport.addTargets')} entries={plan.addTargets} testId="scope-import-targets" t={t} />
    <Entries label={t('scopeImport.addExcludes')} entries={plan.addExcludes} testId="scope-import-excludes" t={t} />
    {count === 0 && <p data-testid="scope-import-nothing" className="text-xs text-redlog-text-dim">{t('scopeImport.nothing')}</p>}
    <RefusedRules rules={plan.refused} t={t} />
    </div>
    {plan.alreadyListed > 0 && <p data-testid="scope-import-already" className="text-xs text-redlog-text-dim">{t('scopeImport.already', { count: plan.alreadyListed })}</p>}
    {plan.unread > 0 && <p data-testid="scope-import-unread" role="alert" className="text-xs text-redlog-warn">{t('scopeImport.unread', { count: plan.unread })}</p>}
    <div className="flex flex-wrap gap-2">
      {count > 0 && <Button type="button" size="compact" data-testid="scope-import-confirm" disabled={busy} onClick={onConfirm}>{t('scopeImport.confirm', { count })}</Button>}
      <Button type="button" size="compact" level="quiet" data-testid="scope-import-cancel" disabled={busy} onClick={onCancel}>{t(count > 0 ? 'scopeImport.discard' : 'common.close')}</Button>
    </div>
  </section>
}
