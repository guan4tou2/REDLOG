import { useEffect, useState } from 'react'
import type { IPStatus } from '../../../../preload/api-contract'
import { shownIpSafety } from '../../../../core/alert/ip-safety'
import { useI18n } from '../../i18n'
import { Button, FIELD_FOCUS_RING } from '../Button'
import { OPEN_RECORDING_STATUS } from '../../lib/shellStore'

// The outward IP's safety on the top bar, on every view (UI-V2-REDESIGN-SPEC
// §8.1, audit P0-1). The HUD can be hidden, so the main window keeps it. Safe
// is quiet grey; exposed is danger red; unknown is amber and never reads as
// safe; offline says so. Pressing it opens the recording status at its IP
// section (IPStatusCard whole).

export type IpShown = 'safe' | 'exposed' | 'unknown' | 'offline'

export function ipShown(status: IPStatus | null, failed: boolean): IpShown {
  if (status?.offline) return 'offline'
  if (failed || !status) return 'unknown'
  const safety = shownIpSafety(status)
  return safety === 'safe' ? 'safe' : safety === 'exposed' ? 'exposed' : 'unknown'
}

const TONE: Record<IpShown, string> = {
  safe: 'text-redlog-text-dim',
  exposed: 'text-redlog-danger',
  unknown: 'text-redlog-warn',
  offline: 'text-redlog-text-dim'
}

export const IP_LABEL: Record<IpShown, string> = {
  safe: 'shell.ipSafe',
  exposed: 'shell.ipExposed',
  unknown: 'shell.ipUnknown',
  offline: 'shell.ipOffline'
}

/** The IP read every surface shares: the first answer, then each change. */
export function useIpStatus(): { status: IPStatus | null; failed: boolean } {
  const [status, setStatus] = useState<IPStatus | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    // A window whose preload predates the bridge reads as unknown, never safe.
    const ip = window.redlog?.ip
    if (!ip?.getStatus) { setFailed(true); return }
    Promise.resolve().then(() => ip.getStatus())
      .then((s) => { if (live) { setStatus(s); setFailed(false) } })
      .catch(() => { if (live) setFailed(true) })
    const off = ip.onStatus?.((s) => { setStatus(s); setFailed(false) })
    return () => { live = false; off?.() }
  }, [])
  return { status, failed }
}

export function IpStatus({ compact = false }: { compact?: boolean }): JSX.Element {
  const { t } = useI18n()
  const { status, failed } = useIpStatus()
  const shown = ipShown(status, failed)
  const address = shown === 'offline' ? null : status?.externalIP ?? null
  const label = t(IP_LABEL[shown])
  return (
    <button
      type="button"
      data-testid="titlebar-ip"
      data-state={shown}
      title={address ? `${label} ${address}` : label}
      aria-label={address ? `${label} ${address}` : label}
      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_RECORDING_STATUS, { detail: { section: 'ip' } }))}
      className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded px-1.5 text-xs hover:bg-redlog-elevated ${FIELD_FOCUS_RING} ${TONE[shown]}`}
    >
      <span>{label}</span>
      {address && !compact && <span className="font-mono tabular-nums">{address}</span>}
    </button>
  )
}

/** One row above the context row while the outward IP is exposed (§8.1). */
export function IpExposedBanner({ onOpenNetwork }: { onOpenNetwork: () => void }): JSX.Element | null {
  const { t } = useI18n()
  const { status, failed } = useIpStatus()
  if (ipShown(status, failed) !== 'exposed') return null
  return (
    <div role="alert" data-testid="ip-exposed-banner" className="flex h-[34px] shrink-0 items-center gap-3 border-b border-redlog-danger/40 bg-redlog-danger/10 px-pad text-sm">
      <span className="text-redlog-danger">{t('shell.ipExposedBanner')}</span>
      {status?.externalIP && <span className="font-mono text-xs tabular-nums text-redlog-text">{status.externalIP}</span>}
      <Button size="compact" className="ml-auto" onClick={onOpenNetwork}>{t('shell.openNetwork')}</Button>
    </div>
  )
}
