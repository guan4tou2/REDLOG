import { ArrowUpRight } from 'lucide-react'
import { HEADER_GUTTER, PAGE_BODY } from '../lib/pageLayout'
import { useEffect, useRef } from 'react'
import { useI18n } from '../i18n'
import { useReadState } from '../lib/readState'
import { useAppCounts } from '../lib/useAppCounts'
import { scopeConfigured } from '../lib/scope'
import { Button } from './Button'
import { TabBar, TabCount } from './TabBar'
import { ScopeRulesEditor, type ScopeRulesRead } from './ScopeRulesEditor'

type Page = 'targets' | 'scope'
const PAGES: Page[] = ['targets', 'scope']

/** What the page can say about the declared rules, and nothing it cannot: a
 *  failed read is its own state, never "not set" and never "in scope". */
async function loadRules(): Promise<ScopeRulesRead> {
  const c = await window.redlog.config.get() as { engagement?: { id?: string }; scope?: { targets?: string[]; excludeTargets?: string[] } } | null
  return {
    allow: c?.scope?.targets ?? [], exclude: c?.scope?.excludeTargets ?? [], configured: scopeConfigured(c?.scope),
    projectId: c?.engagement?.id, absent: { allow: c?.scope?.targets === undefined, exclude: c?.scope?.excludeTargets === undefined }
  }
}

function Dot({ tone }: { tone: 'good' | 'warn' }): JSX.Element {
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone === 'good' ? 'bg-redlog-safe' : 'bg-redlog-warn'}`} />
}

/** Heading, the two pages as tabs with their counts, and the state of the scope
 *  rules, shared by Targets and Scope. The rules are edited in the card; the
 *  rest of their settings stay in Settings. */
export function TargetsScopeHeader({ page, onNavigate, onOpenSettings }: {
  page: Page
  onNavigate: (page: Page) => void
  onOpenSettings: () => void
}): JSX.Element {
  const { t } = useI18n()
  const { scopeObservations } = useAppCounts()
  const rules = useReadState(loadRules)
  const targetCount = useReadState(async () => (await window.redlog.events.aggregateTargets()).length)
  const { retry: retryRules } = rules
  const { retry: retryTargets } = targetCount
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const onSaved = (): void => retryRules()
    window.addEventListener('redlog:config-saved', onSaved)
    // A new target appears while the page is open; one read per burst, not per batch.
    const unsub = window.redlog.events.onNewBatch((events) => {
      if (!events.some((e) => e.targetId || e.data?.detectedTarget)) return
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(retryTargets, 1500)
    })
    return () => { window.removeEventListener('redlog:config-saved', onSaved); unsub(); if (timer.current) clearTimeout(timer.current) }
  }, [retryRules, retryTargets])

  const value = rules.state.value
  const failed = rules.state.phase === 'failed' && !value
  // Core's rule: exclusions alone are not a scope. They are still listed, as
  // a fact, under "not set".
  const configured = !!value && value.configured

  return <div data-testid="targets-scope-header" className="flex shrink-0 px-pad pt-3"><div className={`${PAGE_BODY} flex-1 space-y-3`}>
    <h1 className="min-w-0 text-lg font-semibold text-redlog-text">{t('sidebar.targetsScope')}</h1>
    <TabBar label={t('sidebar.targetsScope')} idPrefix="targets-tab" viewButtons className="border-b border-redlog-border"
      selected={page} onSelect={onNavigate}
      tabs={PAGES.map((id) => {
        // Observations are judged against the rules: with none set, or none
        // readable, "0" would say "judged and clear". Say there is no count.
        const noCount = id === 'scope' && (failed || !configured)
        const count = id === 'targets' ? targetCount.state.value : scopeObservations
        return { id, label: t(id === 'targets' ? 'sidebar.targets' : 'targetsScope.scopeTab'),
          trailing: noCount
            ? () => <span data-testid={`tab-count-${id}`} aria-label={t('targetsScope.noCount')} className="ml-1.5 font-mono text-xs text-redlog-text-faint">—</span>
            : typeof count === 'number' ? (selected: boolean) => <TabCount testId={`tab-count-${id}`} value={count} selected={selected} /> : undefined }
      })} />
    <section data-testid="scope-context" role="status" className="flex flex-wrap items-start gap-3 rounded-lg border border-redlog-border bg-redlog-surface px-4 py-3">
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
      {failed && <Button size="compact" data-testid="scope-context-retry" onClick={retryRules}>{t('common.retry')}</Button>}
      {/* The scope tester, warning switch and scope file live in Settings. */}
      <Button data-testid="targets-scope-settings" size="compact" onClick={onOpenSettings}>{t('targetsScope.openSettings')} <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden /></Button>
    </section>
  </div>
    {/* The page below keeps a scrollbar gutter; this keeps the same one. */}
    <span aria-hidden data-scroll-gutter className={HEADER_GUTTER} />
  </div>
}
