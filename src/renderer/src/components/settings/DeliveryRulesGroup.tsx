import { useEffect, useRef, useState } from 'react'
import { Button } from '../Button'
import { toastDeferred } from '../Toast'
import { StagedLoading } from '../Feedback'
import { FieldGroup } from './SettingsShared'

type Rule = NonNullable<Awaited<ReturnType<Window['redlog']['delivery']['listRules']>>>[number]
type Translate = (key: string, vars?: Record<string, string | number>) => string

export default function DeliveryRulesGroup({ t }: { t: Translate }): JSX.Element {
  const [rules, setRules] = useState<Rule[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const live = useRef(false)
  const removing = useRef(false)

  useEffect(() => {
    live.current = true
    let ignore = false
    const request = window.redlog.delivery?.listRules?.()
    if (!request) setFailed(true)
    void request?.then(rows => { if (!ignore) { setRules(rows); setFailed(rows === null) } })
      .catch(() => { if (!ignore) setFailed(true) })
    return () => { live.current = false; ignore = true }
  }, [])

  function ruleScope(rule: Rule): string {
    return t(rule.scope === 'project' ? 'export.questions.ruleProject' : 'export.questions.ruleMachine')
  }

  // B9: removing a rule is undone by not removing it. The row goes at once;
  // the removal is sent when the undo window closes, and not at all if the
  // operator takes it back, so an undone removal never reaches the project or
  // machine file.
  function remove(rule: Rule): void {
    if (removing.current) return
    const same = (row: Rule): boolean => row.id === rule.id && row.scope === rule.scope
    const before = rules
    setRules(current => current?.filter(row => !same(row)) ?? null)
    toastDeferred(t('settings.deliveryRuleRemoved', { pattern: rule.match.pattern, scope: ruleScope(rule) }), () => {
      removing.current = true
      if (live.current) { setBusy(true); setFailed(false) }
      void (async () => {
        try {
          const ok = await window.redlog.delivery.removeRule(rule.id, rule.scope)
          const remaining = await window.redlog.delivery.listRules()
          if (!live.current) return
          if (!ok || remaining === null) setFailed(true)
          if (remaining !== null) setRules(remaining)
        } catch { if (live.current) setFailed(true) }
        finally { removing.current = false; if (live.current) setBusy(false) }
      })()
    }, {
      // What the removal leads to, which the confirmation used to say.
      why: t(rule.action === 'withhold' ? 'settings.deliveryRuleRemoveWithhold' : 'settings.deliveryRuleRemoveDeliver'),
      revert: () => { if (live.current) setRules(before) }
    })
  }

  return (
    <FieldGroup title={<span data-settings-key="settings.deliveryRules">{t('settings.deliveryRules')}</span>}>
      {rules === null && !failed && (
        <StagedLoading label={t('common.loading')} skeleton={<div className="h-8 rounded bg-redlog-elevated" />} />
      )}
      {failed && <p role="alert" className="text-xs text-redlog-text-dim">{t('settings.deliveryRulesFailed')}</p>}
      {rules?.length === 0 && <p className="text-xs text-redlog-text-dim">{t('settings.deliveryRulesEmpty')}</p>}
      {rules && rules.length > 0 && (
        <ul className="divide-y divide-redlog-border">
          {rules.map(rule => (
            <li key={rule.scope + ':' + rule.id} className="flex items-center gap-2 py-1.5 text-xs">
              <span className="min-w-0 flex-1 truncate" title={rule.match.pattern}>{rule.match.pattern}</span>
              <span>{t(rule.action === 'deliver' ? 'export.questions.deliver' : 'export.questions.withhold')}</span>
              <span>{ruleScope(rule)}</span>
              <Button type="button" size="compact" level="quiet" disabled={busy} onClick={() => void remove(rule)}>
                {t('settings.deliveryRulesRemove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </FieldGroup>
  )
}
