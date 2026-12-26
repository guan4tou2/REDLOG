import { ArrowUpRight } from 'lucide-react'
import { useEffect } from 'react'
import { HEADER_GUTTER } from '../lib/pageLayout'
import { useI18n } from '../i18n'
import { useReadState, type UseReadState } from '../lib/readState'
import { scopeConfigured } from '../lib/scope'
import { Button } from './Button'
import { ScopeRulesEditor, type ScopeRulesRead } from './ScopeRulesEditor'

/** What the page can say about the declared rules, and nothing it cannot: a
 *  failed read is its own state, never "not set" and never "in scope". */
async function loadRules(): Promise<ScopeRulesRead> {
  const c = await window.redlog.config.get() as { engagement?: { id?: string }; scope?: { targets?: string[]; excludeTargets?: string[] } } | null
  return {
    allow: c?.scope?.targets ?? [], exclude: c?.scope?.excludeTargets ?? [], configured: scopeConfigured(c?.scope),
    projectId: c?.engagement?.id, absent: { allow: c?.scope?.targets === undefined, exclude: c?.scope?.excludeTargets === undefined }
  }
}

/** The declared rules, read once for the Targets view: its rules strip and
 *  its out-of-scope row both answer from this one read. */
export function useScopeRules(): UseReadState<ScopeRulesRead> {
  const rules = useReadState(loadRules)
  const { retry } = rules
  useEffect(() => {
    const onSaved = (): void => retry()
    window.addEventListener('redlog:config-saved', onSaved)
    return () => window.removeEventListener('redlog:config-saved', onSaved)
  }, [retry])
  return rules
}

/** What the rules read can say: unreadable, set, or not set. A failed read is
 *  never "not set", and exclusions alone are not a scope (core's rule). */
export function rulesStanding(rules: UseReadState<ScopeRulesRead>): { failed: boolean; configured: boolean; value: ScopeRulesRead | null } {
  const value = rules.state.value
  return { failed: rules.state.phase === 'failed' && !value, configured: !!value && value.configured, value }
}

function Dot({ tone }: { tone: 'good' | 'warn' }): JSX.Element {
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone === 'good' ? 'bg-redlog-safe' : 'bg-redlog-warn'}`} />
}

/** The state of the scope rules above the Targets view (UI v2 §10.1): the
 *  rules' quick add and undo are here; the rest of their settings stay in
 *  Settings. */
export function TargetsRulesStrip({ rules, onOpenSettings }: {
  rules: UseReadState<ScopeRulesRead>
  onOpenSettings: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { failed, configured, value } = rulesStanding(rules)
  return <div data-testid="targets-rules-strip" className="flex shrink-0 border-b border-redlog-border bg-redlog-surface px-pad"><section data-testid="scope-context" role="status" className="flex min-w-0 flex-1 flex-wrap items-start gap-3 py-2">
    <div className="min-w-[14rem] flex-1">
      {/* Nothing until the first read answers: "not set" is a reading too. */}
      {(failed || value) && <p className="flex items-center gap-2 text-sm font-medium text-redlog-text">
        <Dot tone={configured ? 'good' : 'warn'} />
        {failed ? t('targetsScope.failedTitle') : configured ? t('targetsScope.configuredTitle') : t('targetsScope.unsetTitle')}
      </p>}
      {/* Set, the rules say it; not set and unreadable are said in words,
          and are not the same thing. */}
      {failed && <p className="mt-0.5 text-xs text-redlog-text-dim">{t('targetsScope.failedBody')}</p>}
      {!failed && value && !configured && <p className="mt-0.5 text-xs text-redlog-text-dim">{t('targetsScope.unsetBody')}</p>}
      {!failed && value && <ScopeRulesEditor rules={value} />}
    </div>
    {failed && <Button size="compact" data-testid="scope-context-retry" onClick={rules.retry}>{t('common.retry')}</Button>}
    {/* The scope tester, warning switch and scope file live in Settings. */}
    <Button data-testid="targets-scope-settings" size="compact" onClick={onOpenSettings}>{t('targetsScope.openSettings')} <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden /></Button>
  </section>
    {/* The detail column below scrolls with a gutter; this keeps the same one. */}
    <span aria-hidden data-scroll-gutter className={HEADER_GUTTER} />
  </div>
}
