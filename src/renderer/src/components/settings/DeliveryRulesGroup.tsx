import { useEffect, useState } from 'react'
import { Button } from '../Button'
import { FieldGroup } from './SettingsShared'

type Rule = NonNullable<Awaited<ReturnType<Window['redlog']['delivery']['listRules']>>>[number]
type Translate = (key: string) => string

export default function DeliveryRulesGroup({ t }: { t: Translate }): JSX.Element | null {
  const [rules, setRules] = useState<Rule[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    void window.redlog.delivery?.listRules?.()
      .then(rows => { if (live) { setRules(rows); setFailed(rows === null) } })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [])

  async function remove(rule: Rule): Promise<void> {
    setBusy(true)
    setFailed(false)
    try {
      if (!await window.redlog.delivery.removeRule(rule.id, rule.scope)) { setFailed(true); return }
      const remaining = await window.redlog.delivery.listRules()
      if (remaining === null) setFailed(true)
      else setRules(remaining)
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }

  if (rules === null && !failed) return null
  return (
    <FieldGroup title={t('settings.deliveryRules')}>
      {failed && <p role="alert" className="text-xs text-redlog-text-dim">{t('settings.deliveryRulesFailed')}</p>}
      {rules?.length === 0 && <p className="text-xs text-redlog-text-dim">{t('settings.deliveryRulesEmpty')}</p>}
      {rules && rules.length > 0 && (
        <ul className="divide-y divide-redlog-border">
          {rules.map(rule => (
            <li key={rule.scope + ':' + rule.id} className="flex items-center gap-2 py-1.5 text-xs">
              <span className="min-w-0 flex-1 truncate" title={rule.match.pattern}>{rule.match.pattern}</span>
              <span>{t(rule.action === 'deliver' ? 'export.questions.deliver' : 'export.questions.withhold')}</span>
              <span>{t(rule.scope === 'project' ? 'export.questions.ruleProject' : 'export.questions.ruleMachine')}</span>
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
