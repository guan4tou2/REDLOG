// #101: WSL in NAT (or unset) networking cannot reach RedLog live; its
// commands arrive late, through the pending handoff. Every way into WSL
// capture says so at the point of connecting: Settings' distro list and the
// first-run "Record my WSL" flow draw this one notice, with the same copy.
//
// `mirrored` and an unknown mode draw nothing here.

import { useI18n } from '../i18n'

export type WslNetworkMode = 'mirrored' | 'nat' | 'not-configured'

export function WslNetworkNotice({ mode }: { mode: WslNetworkMode | null | undefined }): JSX.Element | null {
  const { t } = useI18n()
  if (mode === 'nat') {
    return (
      <div data-testid="wsl-network-notice" data-mode="nat" className="px-3 py-2 rounded border border-redlog-warn/50 bg-redlog-warn/12 space-y-1">
        <p className="text-xs text-redlog-warn">{t('settings.wsl.networkNat')}</p>
        <p className="text-xs text-redlog-warn/80">{t('settings.wsl.natFix')}</p>
      </div>
    )
  }
  if (mode === 'not-configured') {
    return (
      <div data-testid="wsl-network-notice" data-mode="not-configured" className="px-3 py-2 rounded border border-redlog-warn/50 bg-redlog-warn/12 space-y-1">
        <p className="text-xs text-redlog-warn/80">{t('settings.wsl.networkNotConfigured')}</p>
        <p className="text-xs text-redlog-warn/70">{t('settings.wsl.natFix')}</p>
      </div>
    )
  }
  return null
}
