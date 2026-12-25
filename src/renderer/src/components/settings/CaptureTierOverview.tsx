import { Button } from '../Button'
import { FieldGroup } from './SettingsShared'
import { CAPTURE_TIERS, LANE_TIER, lanesOfTier, sourcesOfTier, type CaptureSourcePage, type CaptureTierSource } from '../../../../core/capture-tiers'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** C2.2: the capture sources and timeline lanes in three tiers, so the page
 *  says what to turn on first. It describes only: no tier filters or drops an
 *  event, and the switches stay in their own rows. A source on this page lands
 *  on its row; one elsewhere opens its page. */
export function CaptureTierOverview({ t, onOpenPage, onLandRow }: {
  t: Translate
  onOpenPage: (page: CaptureSourcePage) => void
  onLandRow: (rowId: string) => void
}): JSX.Element {
  const open = (source: CaptureTierSource): void => {
    if (source.rowId) onLandRow(source.rowId)
    else onOpenPage(source.page)
  }
  return (
    <FieldGroup title={t('captureTiers.title')}>
      <div data-testid="capture-tiers" className="space-y-3 rounded border border-redlog-border bg-redlog-surface/50 p-3 text-xs">
        <p className="text-redlog-text-dim">{t('captureTiers.intro')}</p>
        <ul className="divide-y divide-redlog-border-subtle">
          {CAPTURE_TIERS.map((tier) => (
            <li key={tier} data-testid={`capture-tier-${tier}`} className="space-y-1.5 py-2 first:pt-0 last:pb-0">
              <p className="text-redlog-text">{t(`captureTiers.${tier}.title`)}</p>
              <p className="text-redlog-text-dim">{t(`captureTiers.${tier}.hint`)}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-redlog-text-faint">{t('captureTiers.sources')}</span>
                {sourcesOfTier(tier).map((source) => (
                  <Button key={source.id} size="compact" level="secondary" data-testid={`capture-tier-source-${source.id}`} onClick={() => open(source)}>
                    {t(source.labelKey)}
                  </Button>
                ))}
              </div>
              <p className="text-redlog-text-faint">
                {t('captureTiers.lanes', { lanes: lanesOfTier(tier).map((lane) => t(LANE_TIER[lane].labelKey)).join(t('captureTiers.separator')) })}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </FieldGroup>
  )
}
