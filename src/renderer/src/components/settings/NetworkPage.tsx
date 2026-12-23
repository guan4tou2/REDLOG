import { FIELD_FOCUS_RING } from '../Button'
import { useState } from 'react'
import { toast } from '../Toast'
import { useI18n } from '../../i18n'
import { IconButton } from '../IconButton'
import { FieldGroup, NumberField, ListField, isMacOS, type ConfigState } from './SettingsShared'
import { CheckRow } from './CheckRow'
import { PROSE_WIDTH } from '../../lib/pageLayout'
import { isComposing } from '../../lib/ime'

const DEFAULT_VPN_ADAPTERS = [
  { name: 'WireGuard', pattern: 'wireguard|^wg\\d', enabled: true },
  { name: 'OpenVPN (tun/tap)', pattern: '^(tun|tap)\\d|openvpn', enabled: true },
  { name: 'Tailscale', pattern: 'tailscale', enabled: true },
  { name: 'NordVPN', pattern: 'nordlynx|nordvpn', enabled: true },
  { name: 'ProtonVPN', pattern: 'proton', enabled: true },
  { name: 'Cisco AnyConnect', pattern: 'cisco\\s*anyconnect', enabled: true },
  { name: 'Fortinet / FortiClient', pattern: 'fortinet|forticlient', enabled: true },
  { name: 'GlobalProtect', pattern: 'globalprotect', enabled: true },
  { name: 'Juniper / Pulse Secure', pattern: 'juniper|pulse\\s*secure', enabled: true },
  { name: 'IPSec', pattern: '^ipsec', enabled: true },
  { name: 'PPP', pattern: '^ppp', enabled: true },
  { name: 'macOS utun', pattern: '^utun', enabled: true },
]
const builtinPatterns = new Set(DEFAULT_VPN_ADAPTERS.map((a) => a.pattern))

function VpnAdaptersField({ config, setConfig }: { config: ConfigState; setConfig: (c: ConfigState) => void }): JSX.Element {
  const { t } = useI18n()
  const adapters = config.network.vpnAdapters ?? DEFAULT_VPN_ADAPTERS
  const [newName, setNewName] = useState('')
  const [newPattern, setNewPattern] = useState('')

  const update = (list: typeof adapters): void => {
    setConfig({ ...config, network: { ...config.network, vpnAdapters: list } })
  }

  const toggle = (idx: number): void => {
    const next = adapters.map((a, i) => i === idx ? { ...a, enabled: !a.enabled } : a)
    update(next)
  }

  const addCustom = (): void => {
    const name = newName.trim()
    const pattern = newPattern.trim()
    if (!name || !pattern) return
    try { new RegExp(pattern) } catch { return }
    update([...adapters, { name, pattern, enabled: true }])
    setNewName('')
    setNewPattern('')
  }

  const remove = (idx: number): void => {
    update(adapters.filter((_, i) => i !== idx))
  }

  return (
    <div>
      <label className="block text-xs text-redlog-text-dim mb-1">{t('settings.vpnAdapters')}</label>
      <p className="text-xs text-redlog-text-faint mb-2">{t('settings.vpnAdaptersHint')}</p>
      <div className="grid gap-x-4 gap-y-1" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 22rem), 1fr))' }}>
        {adapters.map((a, i) => (
          <div key={i} className="min-w-0 flex flex-wrap items-center gap-x-2">
            <CheckRow
              checked={a.enabled}
              onChange={() => toggle(i)}
              label={a.name}
            />
            <span className="text-xs text-redlog-text-faint font-mono truncate max-w-[240px]" title={a.pattern}>{a.pattern}</span>
            {!builtinPatterns.has(a.pattern) && (
              <IconButton label={t('common.removeItem', { item: a.name })} onClick={() => remove(i)} className="text-redlog-text-faint hover:text-redlog-danger text-xs">&times;</IconButton>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 pt-2 border-t border-redlog-border">
        <p className="text-xs text-redlog-text-dim mb-1">{t('settings.vpnAddCustom')}</p>
        <div className="flex flex-wrap gap-1">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t('settings.vpnNamePlaceholder')}
            aria-label={t('settings.vpnNamePlaceholder')}
            className={`min-w-0 basis-40 flex-1 bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs text-redlog-text focus:border-redlog-accent ${FIELD_FOCUS_RING}`}
          />
          <input
            value={newPattern}
            onChange={(e) => setNewPattern(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !isComposing(e)) addCustom() }}
            placeholder={t('settings.vpnPatternPlaceholder')}
            aria-label={t('settings.vpnPatternPlaceholder')}
            className={`min-w-0 basis-40 flex-1 bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs text-redlog-text font-mono focus:border-redlog-accent ${FIELD_FOCUS_RING}`}
          />
          <IconButton label={t('common.addItem')} onClick={addCustom} className="px-2 py-1 bg-redlog-elevated text-redlog-text-dim text-xs hover:bg-redlog-elevated-hover">+</IconButton>
        </div>
      </div>
    </div>
  )
}

export default function NetworkPage({
  config, setConfig, t
}: {
  config: ConfigState
  setConfig: (c: ConfigState) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  return (
    <>
      <FieldGroup title={t('settings.ipSafety')}>
        {/* Adapter detection used to be its own group. It exists only to
            answer this group's question — is my traffic where I think it
            is — and reading it as a separate subject made "am I exposed"
            look like two unrelated settings instead of one. */}
        <ListField
          label={t('settings.whitelist')}
          items={config.network.whitelist}
          onChange={(items) => setConfig({ ...config, network: { ...config.network, whitelist: items } })}
          placeholder={t('settings.safeIpPlaceholder')}
        />
        <ListField
          label={t('settings.blacklist')}
          items={config.network.blacklist}
          onChange={(items) => setConfig({ ...config, network: { ...config.network, blacklist: items } })}
          placeholder={t('settings.exposedIpPlaceholder')}
        />
        <VpnAdaptersField config={config} setConfig={setConfig} />
      </FieldGroup>
      {/* Was "Polling", which read as a tuning knob and is why I nearly deleted
          it. It is not: every field here decides what RedLog itself sends
          out to the network and to whom — which resolver or third-party
          echo service learns your address, how often, and from where.
          During an engagement that is OPSEC surface, and SS1's operator
          has to be able to see it, not discover it in a packet capture. */}
      <FieldGroup title={t('settings.ownTraffic')}>
        {/* Offline first: it turns off every request the fields under it
            tune, so it is the one to find without reading the others. */}
        <div>
          <CheckRow
            checked={config.network.offline === true}
            onChange={(offline) => setConfig({ ...config, network: { ...config.network, offline } })}
            label={t('settings.offline')}
          />
          <p className={`text-xs text-redlog-text-faint ${PROSE_WIDTH}`}>{t('settings.offlineHint')}</p>
        </div>
        <div>
          <label className="block text-xs text-redlog-text-dim mb-1">{t('settings.ipMode')}</label>
          <div className="flex flex-wrap gap-1">
            {(['auto', 'dns', 'http'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setConfig({ ...config, network: { ...config.network, ipMode: m } })}
                className={`px-3 py-1 text-xs rounded transition-colors ${
                  (config.network.ipMode ?? 'auto') === m ? 'bg-redlog-elevated text-redlog-text border border-redlog-border' : 'bg-redlog-elevated text-redlog-text-dim hover:bg-redlog-elevated-hover'
                }`}
              >
                {t(`settings.ipMode.${m}`)}
              </button>
            ))}
          </div>
          <p className="text-xs text-redlog-text-faint mt-1">{t('settings.ipModeHint')}</p>
        </div>
        {/* Every platform: off keeps the SSID off every surface (main drops it
            before the HUD sees it). Only macOS also needs Location Services. */}
        <div>
          <CheckRow
            checked={config.network.showWifiName ?? false}
            onChange={(on) => {
              setConfig({ ...config, network: { ...config.network, showWifiName: on } })
              // Trigger the macOS Location Services prompt; once granted,
              // the OS un-redacts the SSID for the next network poll.
              if (on && isMacOS && navigator.geolocation) {
                navigator.geolocation.getCurrentPosition(() => {}, () => {}, { timeout: 10000, maximumAge: 0 })
              }
            }}
            label={t('settings.showWifiName')}
          />
          {isMacOS && <p className="text-xs text-redlog-text-faint mt-1">{t('settings.showWifiNameHint')}</p>}
        </div>
        <NumberField
          label={t('settings.checkInterval')}
          value={config.network.checkInterval}
          min={1}
          onCommit={(n) => setConfig({ ...config, network: { ...config.network, checkInterval: n } })}
          invalid={t('settings.numberInvalidMin', { min: 1 })}
          pending={t('settings.numberPending')}
        />
        <p className="text-xs text-redlog-warn/80">{t('settings.pollingOpsecHint')}</p>
        <NumberField
          label={t('settings.confirmations')}
          value={config.network.confirmations ?? 3}
          min={1}
          onCommit={(n) => setConfig({ ...config, network: { ...config.network, confirmations: n } })}
          invalid={t('settings.numberInvalidMin', { min: 1 })}
          pending={t('settings.numberPending')}
        />
        <p className="text-xs text-redlog-text-faint">{t('settings.confirmationsHint')}</p>
        <ListField
          label={t('settings.ipProviders')}
          items={config.network.providers ?? []}
          onChange={(items) => setConfig({ ...config, network: { ...config.network, providers: items } })}
          placeholder="https://ip.internal.example/json"
        />
        <p className="text-xs text-redlog-text-faint">{t('settings.ipProvidersHint')}</p>
      </FieldGroup>
    </>
  )
}
