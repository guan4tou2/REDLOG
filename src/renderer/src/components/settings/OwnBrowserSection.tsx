import { useState } from 'react'
import { Button } from '../Button'
import { CopyButton } from '../CopyButton'
import { toast } from '../Toast'
import { CheckRow } from './CheckRow'
import { formatDateTime } from '../../lib/time'
import { useReadState, describeError } from '../../lib/readState'
import { PROXY_CLIENTS, proxyFields, listenerParts, hasBackgroundRules, withBackgroundRules, type ProxyClient } from '../../../../core/own-browser-setup'
import type { ConfigState } from './SettingsShared'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** Path B: the operator's own browser, pointed at RedLog's listener by the
 *  operator. RedLog never opens or changes that browser's profile (#109).
 *  What it offers: the values to type into a proxy extension or Firefox, the
 *  CA as a file, an optional install of the CA in the system store, and a
 *  filter for what the browser sends on its own account. */
export function OwnBrowserSection({ t, url, caSha1, config, setConfig }: {
  t: Translate
  /** The listener's URL while it runs, else null. */
  url: string | null
  /** The capture CA's SHA-1 (hex, upper case), when it exists. */
  caSha1: string | null
  config: ConfigState
  setConfig: (c: ConfigState) => void
}): JSX.Element {
  const [client, setClient] = useState<ProxyClient>('foxyproxy')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const footprint = useReadState(async () => window.redlog.hooks.footprint())
  const listener = listenerParts(url)
  const store = footprint.state.value?.systemCaStore ?? null
  const installed = caSha1 ? footprint.state.value?.systemCa?.find((e) => e.sha1 === caSha1 && e.store === store) ?? null : null
  const personal = config.scope?.personalDomains as string[] | undefined
  const filterOn = hasBackgroundRules(personal)
  // Every host was in the operator's own rules before: on, and unchecking
  // takes nothing out, so say so instead of looking like a switch that fails.
  const filterAlready = filterOn && (config.scope?.backgroundRulesAdded ?? []).length === 0

  async function exportCa(): Promise<void> {
    try {
      const r = await window.redlog.hooks.exportCa()
      if (r.ok) toast(t('settings.ownBrowser.exported', { path: r.path }), 'success')
      else if (r.reason !== 'cancelled') toast(t('settings.ownBrowser.exportFailed'), { type: 'error', detail: r.error ?? r.reason })
    } catch (e) {
      toast(t('settings.ownBrowser.exportFailed'), { type: 'error', detail: describeError(e) })
    }
  }

  async function install(): Promise<void> {
    if (!caSha1) return
    setBusy(true)
    try {
      const r = await window.redlog.hooks.installSystemCa(caSha1)
      if (r.ok && r.entry.unconfirmed) toast(t('settings.ownBrowser.installUnconfirmed'), 'info')
      else if (r.ok) toast(t('settings.ownBrowser.installDone'), 'success')
      else if (r.reason === 'cancelled') toast(t('settings.systemPromptClosed'), 'info')
      else toast(t('settings.ownBrowser.installFailed', { error: r.error ?? t(`settings.ownBrowser.reason.${r.reason}`) }), 'error')
      footprint.retry()
    } catch (e) {
      toast(t('settings.ownBrowser.installFailed', { error: describeError(e) }), 'error')
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }

  return (
    <div data-testid="own-browser" className="space-y-3 border-t border-redlog-border-subtle pt-3 text-xs">
      <div className="space-y-0.5">
        <p className="text-sm text-redlog-text">{t('settings.ownBrowser.title')}</p>
        <p className="text-redlog-text-faint">{t('settings.ownBrowser.hint')}</p>
      </div>

      {!listener ? (
        <p data-testid="own-browser-stopped" className="text-redlog-text-dim">{t('settings.ownBrowser.proxyStopped')}</p>
      ) : (
        <div className="space-y-2">
          <div role="group" aria-label={t('settings.ownBrowser.clientGroup')} className="flex flex-wrap gap-2">
            {PROXY_CLIENTS.map((c) => (
              <Button key={c} size="compact" level="secondary" data-testid={`own-browser-client-${c}`}
                className="aria-pressed:border-redlog-accent aria-pressed:bg-redlog-accent/10"
                aria-pressed={client === c} onClick={() => setClient(c)}>
                {t(`settings.ownBrowser.client.${c}`)}
              </Button>
            ))}
          </div>
          <p className="text-redlog-text-dim">{t(`settings.ownBrowser.where.${client}`)}</p>
          <dl data-testid="own-browser-fields" className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
            {proxyFields(client, listener).map((f) => {
              const value = f.value.startsWith('value.') ? t(`settings.ownBrowser.${f.value}`) : f.value
              return (
                <div key={f.field} className="contents">
                  <dt className="text-redlog-text-dim">{t(`settings.ownBrowser.${f.field}`)}</dt>
                  <dd className="flex min-w-0 items-center gap-2">
                    {f.copy ? <code className="break-all rounded border border-redlog-border bg-redlog-bg px-2 py-0.5 font-mono text-redlog-text">{value}</code>
                      : <span className="text-redlog-text">{value}</span>}
                    {f.copy && <CopyButton text={value} />}
                  </dd>
                </div>
              )
            })}
          </dl>
          <p className="text-redlog-text-faint">{t('settings.ownBrowser.verify')}</p>
        </div>
      )}

      <div data-testid="own-browser-ca" className="space-y-2">
        {!caSha1 ? (
          <p className="text-redlog-text-dim">{t('settings.ownBrowser.noCa')}</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <Button level="secondary" data-testid="own-browser-export-ca" onClick={() => void exportCa()}>{t('settings.ownBrowser.exportCa')}</Button>
              {store && !installed && !confirming && (
                <Button level="secondary" data-testid="own-browser-install-ca" disabled={busy || footprint.state.phase === 'loading'} onClick={() => setConfirming(true)}>
                  {t('settings.ownBrowser.installCa')}
                </Button>
              )}
            </div>
            {store && <p className="text-redlog-text-faint">{t('settings.ownBrowser.firefoxStore')}</p>}
            {!store && <p className="text-redlog-text-faint">{t('settings.ownBrowser.linuxCa')}</p>}
            {installed && (
              <p data-testid="own-browser-ca-installed" className="text-redlog-text-dim">
                {t('settings.ownBrowser.installed', { date: formatDateTime(installed.at, { year: true }) })}
              </p>
            )}
            {installed?.unconfirmed && (
              <p data-testid="own-browser-ca-unconfirmed" className="text-redlog-warn">{t('settings.ownBrowser.installUnconfirmed')}</p>
            )}
            {confirming && (
              <div data-testid="own-browser-install-confirm" role="alertdialog" aria-labelledby="own-browser-install-title" className="space-y-2 rounded border border-redlog-border bg-redlog-surface/50 p-3">
                <p id="own-browser-install-title" className="text-sm text-redlog-text">{t('settings.ownBrowser.confirmTitle')}</p>
                <p className="text-redlog-text-dim">{t(store === 'macos-system' ? 'settings.ownBrowser.confirmStoreMac' : 'settings.ownBrowser.confirmStoreWin')}</p>
                <p className="text-redlog-text-dim">{t('settings.ownBrowser.confirmBody', { sha1: caSha1 })}</p>
                <p className="text-redlog-text-dim">{t(store === 'macos-system' ? 'settings.ownBrowser.confirmPromptMac' : 'settings.ownBrowser.confirmPromptWin')}</p>
                <div className="flex gap-2">
                  <Button level="danger" disabled={busy} data-testid="own-browser-install-confirm-yes" onClick={() => void install()}>
                    {busy ? t('settings.ownBrowser.installing') : t('settings.ownBrowser.confirmInstall')}
                  </Button>
                  <Button level="secondary" disabled={busy} onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <CheckRow
        testId="own-browser-noise"
        checked={filterOn}
        onChange={(on) => setConfig({ ...config, scope: { ...config.scope, ...withBackgroundRules(personal, config.scope?.backgroundRulesAdded, on) } })}
        label={t('settings.ownBrowser.noiseFilter')}
      />
      <p className="text-redlog-text-faint">{t('settings.ownBrowser.noiseFilterHint')}</p>
      {filterAlready && <p data-testid="own-browser-noise-already" className="text-redlog-text-dim">{t('settings.ownBrowser.noiseFilterAlready')}</p>}
    </div>
  )
}
