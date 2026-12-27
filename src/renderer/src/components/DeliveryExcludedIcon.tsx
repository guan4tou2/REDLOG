import { MinusCircle } from '@phosphor-icons/react'
import { useI18n } from '../i18n'

export function DeliveryExcludedIcon({ testId }: { testId?: string }): JSX.Element {
  const { t } = useI18n()
  const label = t('timeline.doNotExportActive')
  return <span role="img" aria-label={label} title={label} data-testid={testId} className="shrink-0 text-redlog-text-dim">
    <MinusCircle size={13} aria-hidden />
  </span>
}
