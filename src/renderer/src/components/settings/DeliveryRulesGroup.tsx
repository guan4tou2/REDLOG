import { useEffect, useRef, useState } from 'react'
import { Button } from '../Button'
import { confirmGraded } from '../ConfirmDialog'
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

  async function remove(rule: Rule): Promise<void> {
    if (removing.current) return
    removing.current = true
    try {
      const label = t('settings.deliveryRulesRemove')
      const confirmed = await confirmGraded({
        level: 'irreversible',
        title: label,
        message: t('settings.deliveryRuleRemoveMatch', { pattern: rule.match.pattern, scope: ruleScope(rule) }),
        consequences: [
          t(rule.action === 'withhold' ? 'settings.deliveryRuleRemoveWithhold' : 'settings.deliveryRuleRemoveDeliver')
        ],
        confirmLabel: label
      })
      if (!confirmed || !live.current) return
      setBusy(true)
      setFailed(false)

      if (!await window.redlog.delivery.removeRule(rule.id, rule.scope)) {
        setFailed(true)
        return
      }
      setRules(current => current?.filter(row => row.id !== rule.id || row.scope !== rule.scope) ?? null)
      const remaining = await window.redlog.delivery.listRules()
      if (remaining === null) setFailed(true)
      else setRules(remaining)
    } catch { setFailed(true) }
    finally {
      removing.current = false
      setBusy(false)
    }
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
