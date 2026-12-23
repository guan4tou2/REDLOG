import { useEffect, useRef, useState } from 'react'
import { RuntimePreparation } from '../CapturePreparation'
import { HttpCaptureStep } from '../HttpCaptureStep'
import { DEFAULT_CDP_PORT } from '../../lib/defaults'
import { NumberField, type ConfigState } from './SettingsShared'
import { DEFAULT_BROWSER } from '../../../../core/browser-defaults'
import BrowserPanel from './BrowserPanel'
import { useReadState } from '../../lib/readState'
import { SetupAndTeardown } from './ManualStepList'
import { Button } from '../Button'
import { SectionLabel } from '../SectionLabel'

// The browser RedLog launches, and the HTTP capture proxy it wires that
// browser to, are capture sources: they decide what ends up in the record.
// They sat on the Network page beside the VPN and IP-exposure settings,
// which answer a different question - am I where I think I am - so an
// operator looking for 'where does my web traffic get recorded' had to
// know to look under network security to find it.
export default function BrowserPage({
  config, setConfig, t
}: {
  config: ConfigState
  setConfig: (c: ConfigState) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  const [preparing, setPreparing] = useState(false)
  const hook = useReadState(async () => (await window.redlog.hooks.detect()).find(item => item.id === 'mitmproxy') ?? null)
  const [verify, setVerify] = useState(false)
  const [connection, setConnection] = useState<{ phase: 'idle' | 'loading' | 'success' | 'failed'; message?: string }>({ phase: 'idle' })
  const request = useRef(0)
  const port = config.browser?.cdpPort ?? DEFAULT_CDP_PORT
  const platform = window.redlog.platform
  const chromeCommand = platform === 'win32' ? 'chrome.exe'
    : platform === 'darwin' ? 'open -a "Google Chrome" --args'
      : 'google-chrome'
  // #108: Chrome 136 and later ignore the debugging port on the default
  // profile, so the command names another folder. Measured with Chrome 158.
  const chromeProfileDir = platform === 'win32' ? '%TEMP%\\redlog-chrome' : '/tmp/redlog-chrome'
  useEffect(() => {
    setConnection({ phase: 'idle' })
    return () => { request.current++ }
  }, [port])
  // #138 S2: the port of a Chrome the operator starts themselves is for the
  // few who do that, so it is closed until asked for. It must not hide a
  // setting that is in effect: a port other than the default opens it, and so
  // does a search hit or link that lands inside (Settings opens the enclosing
  // <details>, which reports here through onToggle).
  const [cdpOpen, setCdpOpen] = useState(port !== DEFAULT_CDP_PORT)
  useEffect(() => { if (port !== DEFAULT_CDP_PORT) setCdpOpen(true) }, [port])
  // A check that answers after the section was closed is still shown.
  useEffect(() => { if (connection.phase === 'success' || connection.phase === 'failed') setCdpOpen(true) }, [connection.phase])
  const checkConnection = async () => {
    const id = ++request.current
    setConnection({ phase: 'loading' })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const tab = await Promise.race([
        (async () => { await window.redlog.cdp.setPort(port); return window.redlog.cdp.getTab() })(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(t('settings.cdpTimeout'))), 10_000) })
      ])
      if (id !== request.current) return
      setConnection(tab.connected
        ? { phase: 'success', message: t('settings.cdpConnected', { title: tab.title ?? '', url: tab.url ?? '' }) }
        : { phase: 'failed', message: tab.timedOut ? t('settings.cdpTimeout') : t('settings.cdpNotConnected', { port: String(port) }) })
    } catch (error) {
      if (id === request.current) setConnection({ phase: 'failed', message: error instanceof Error ? error.message : String(error) })
    } finally { clearTimeout(timer) }
  }
  return (
    <>
      {preparing && <RuntimePreparation source="web" onClose={() => setPreparing(false)} />}
      <BrowserPanel t={t} config={config} setConfig={setConfig}
        afterState={<div>
          <Button level="secondary" aria-expanded={verify} aria-controls="http-verification-panel" onClick={() => setVerify(open => !open)}>{t('firstRun.http.verifySettings')}</Button>
          {verify && <div id="http-verification-panel" className="mt-3"><HttpCaptureStep onPrepare={() => setPreparing(true)} /></div>}
        </div>}
        afterListener={<>
          {hook.state.phase === 'failed' && <div role="alert" className="text-xs text-redlog-danger">
            {hook.state.error} <Button size="compact" level="quiet" onClick={hook.retry}>{t('common.retry')}</Button>
          </div>}
          {hook.state.value && <details>
            <summary className="min-h-8 cursor-pointer text-xs text-redlog-text content-center">{t('settings.hookOptionalSteps')}</summary>
            <SetupAndTeardown setup={hook.state.value.manualSteps} teardown={hook.state.value.removalSteps} t={t} />
          </details>}
        </>} />
      <details data-testid="browser-advanced-routing" open={cdpOpen} onToggle={(e) => setCdpOpen(e.currentTarget.open)}>
        <summary className="min-h-8 cursor-pointer text-xs text-redlog-text content-center">{t('settings.cdpAdvanced')}</summary>
        <div className="mt-1 space-y-2">
        {/* #99: the port of a Chrome the operator starts themselves. RedLog's
            capture browser is read over a pipe and never opens it, so it sits
            here, with the command that opens it, not among that browser's
            settings. */}
        <SectionLabel>{t('settings.cdp')}</SectionLabel>
        <NumberField
          label={t('settings.cdpPort')}
          value={port}
          min={1}
          max={65535}
          onCommit={(n) => setConfig({ ...config, browser: { ...DEFAULT_BROWSER, ...config.browser, cdpPort: n } })}
          invalid={t('settings.numberInvalidRange', { min: 1, max: 65535 })}
          pending={t('settings.numberPending')}
        />
        <p className="text-xs text-redlog-text-faint mb-2">
          {t('settings.cdpHint', { command: chromeCommand, port, dir: chromeProfileDir })}
        </p>
        <Button level="secondary" disabled={connection.phase === 'loading'} onClick={() => void checkConnection()}>
          {connection.phase === 'loading' ? t('common.loading') : connection.phase === 'failed' ? t('common.retry') : t('settings.testConnection')}
        </Button>
        {connection.message && <p data-testid="cdp-connection-result" role={connection.phase === 'failed' ? 'alert' : 'status'} className={`mt-2 text-xs ${connection.phase === 'failed' ? 'text-redlog-danger' : 'text-redlog-text'}`}>{connection.message}</p>}
        </div>
      </details>
    </>
  )
}
