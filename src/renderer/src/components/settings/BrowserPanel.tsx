import { useState, useEffect, useId, useRef } from 'react'
import { formatDateTime } from '../../lib/time'
import { toast } from '../Toast'
import { DEFAULT_CAPTURE_PORT, DEFAULT_CAPTURE_HOST } from '../../lib/defaults'
import { FieldGroup, Field, NumberField, type ConfigState } from './SettingsShared'
import { CheckRow } from './CheckRow'
import { OwnBrowserSection } from './OwnBrowserSection'
import { followCaptureEndpoint, isLoopbackHost } from '../../../../core/managed-proxy-url'
import { DEFAULT_BROWSER } from '../../../../core/browser-defaults'
import { captureLimits, MAX_BODY_LIMIT_BYTES, MIN_BODY_LIMIT_BYTES } from '../../../../core/capture-limits'
import { CaCommand, caTrustCommand, caUntrustCommand, thisOs } from '../HttpCaptureStep'
import { CopyButton } from '../CopyButton'
import { Button } from '../Button'
import { UpstreamChainCheck } from '../UpstreamChainCheck'
import { proxyErrorText } from '../../lib/httpCaptureState'
import { useReadState } from '../../lib/readState'
import { useRevalidateOnFocus } from '../../hooks/useRevalidateOnFocus'
import { launchedToast, launchErrorText } from '../../lib/browserLaunchOutcome'
import { BROWSER_CATALOG, resolveBrowser, type DetectedBrowser } from '../../../../core/browser-catalog'

const listenerOf = (url: string): string => { try { return new URL(url).host } catch { return url } }

/** Which browser RedLog starts: every catalogued browser found here, the
 *  unsupported ones listed with their reason rather than hidden. The note
 *  under it is for the browser a launch would start (`resolveBrowser`), so a
 *  custom binary or an automatic pick that is Firefox says what Firefox
 *  records. */
function BrowserChoice({ t, cfg, onChange }: {
  t: (key: string, vars?: Record<string, string | number>) => string
  cfg: { binary: string; choice?: string; isolateProfile: boolean }
  onChange: (choice: string) => void
}): JSX.Element {
  const id = useId()
  const statusId = `${id}-status`
  const choice = cfg.choice ?? ''
  const list = useReadState(() => window.redlog.browser.list())
  const found: DetectedBrowser[] = list.state.value ?? []
  const supported = found.filter((b) => !b.unsupported)
  const auto = resolveBrowser({ binary: '' }, found)
  const launch = resolveBrowser(cfg, found)
  const selected = found.find((b) => b.id === choice)
  const missing = choice !== '' && list.state.phase === 'loaded' && !selected
  const missingName = BROWSER_CATALOG.find((b) => b.id === choice)?.name ?? choice
  const firefoxBlocked = 'path' in launch && launch.family === 'firefox' && !cfg.isolateProfile
  const unsupportedIds = found.filter((b) => b.unsupported).map((b) => `${id}-unsupported-${b.id}`)
  // A retry that succeeds removes the retry button, which would drop focus
  // to the page: move it to the select. One that fails again keeps the
  // button, and focus stays on it.
  const selectRef = useRef<HTMLSelectElement>(null)
  const [retried, setRetried] = useState(false)
  useEffect(() => {
    if (!retried || list.state.phase !== 'loaded') return
    selectRef.current?.focus()
    setRetried(false)
  }, [retried, list.state.phase])
  const status = list.state.phase === 'loading' ? t('settings.browserChoiceLoading')
    : list.state.phase === 'failed' ? t('settings.browserChoiceFailed', { error: list.state.error ?? '' })
      : missing ? t('settings.browserChoiceMissingHint')
        : !cfg.binary && supported.length === 0 ? t('settings.browserNotFound')
          : firefoxBlocked ? t('settings.browserFirefoxNeedsIsolation')
            : 'path' in launch && launch.family === 'firefox' ? t('settings.browserFirefoxNote')
              : t('settings.browserChromiumNote')
  const alarming = list.state.phase === 'failed' || missing || firefoxBlocked
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs text-redlog-text-dim">{t('settings.browserChoice')}</label>
      <select
        id={id}
        ref={selectRef}
        data-testid="browser-choice"
        value={choice}
        disabled={list.state.phase !== 'loaded'}
        aria-describedby={[statusId, ...unsupportedIds].join(' ')}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-8 rounded border border-redlog-border bg-redlog-surface px-2 text-xs"
      >
        <option value="">
          {'path' in auto ? t('settings.browserChoiceAuto', { name: found.find((b) => b.id === auto.id)?.name ?? auto.path }) : t('settings.browserChoiceAutoNone')}
        </option>
        {found.map((b) => (
          <option key={b.id} value={b.id} disabled={!!b.unsupported}>
            {b.unsupported ? t('settings.browserChoiceUnsupported', { name: b.name }) : b.name}
          </option>
        ))}
        {missing && <option value={choice}>{t('settings.browserChoiceMissing', { name: missingName })}</option>}
      </select>
      <p id={statusId} role="status" data-testid="browser-choice-status" className={`text-xs ${alarming ? 'text-redlog-danger' : 'text-redlog-text-faint'}`}>
        {status}
      </p>
      {list.state.phase === 'failed' && (
        <Button size="compact" level="quiet" onClick={() => { setRetried(true); list.retry() }}>{t('common.retry')}</Button>
      )}
      {found.filter((b) => b.unsupported).map((b) => (
        <p key={b.id} id={`${id}-unsupported-${b.id}`} data-testid={`browser-unsupported-${b.id}`} className="text-xs text-redlog-text-faint">
          {t(`settings.browserUnsupported.${b.unsupported}`, { name: b.name })}
        </p>
      ))}
    </div>
  )
}

/** `afterState` is drawn at the end of the capture group (the page's
 *  verification step) and `afterListener` between the listener settings and
 *  the optional browser (the manual steps for an own mitmproxy). */
export default function BrowserPanel({
  t, config, setConfig, afterState, afterListener
}: {
  t: (key: string, vars?: Record<string, string | number>) => string
  config: ConfigState
  setConfig: (c: ConfigState) => void
  afterState?: React.ReactNode
  afterListener?: React.ReactNode
}): JSX.Element {
  const b = config.browser ?? { ...DEFAULT_BROWSER, extraArgs: [] }
  const profileNoticeId = useId()
  const httpCapture = config.httpCapture ?? { port: DEFAULT_CAPTURE_PORT, listenHost: DEFAULT_CAPTURE_HOST }
  const listenHost = (httpCapture.listenHost ?? DEFAULT_CAPTURE_HOST) || DEFAULT_CAPTURE_HOST
  const exposed = !isLoopbackHost(listenHost)
  const limits = captureLimits(config as Parameters<typeof captureLimits>[0])
  const [detected, setDetected] = useState<string | null>(null)
  const proxyRead = useReadState(async () => {
    const status = await window.redlog.httpCapture.status()
    if (!status || !['stopped', 'starting', 'running', 'unavailable', 'failed'].includes(status.state)) throw new Error(t('httpCapture.statusUnknown'))
    return status
  })
  const proxyStatus = proxyRead.state.value ?? { state: 'stopped' as const, url: null }
  const proxyKnown = proxyRead.state.phase === 'loaded'
  const [proxyBusy, setProxyBusy] = useState(false)
  const [proxyActionError, setProxyActionError] = useState<string | null>(null)
  const [staleTerminals, setStaleTerminals] = useState(0)

  useRevalidateOnFocus(() => { if (!proxyBusy) proxyRead.retry() })
  // Opening Settings may catch a start already in progress (the first-run card,
  // the capture browser). Recheck
  // that transition rather than leaving its disabled button stuck forever.
  useEffect(() => {
    if (!proxyKnown || proxyBusy || proxyStatus.state !== 'starting') return
    const timer = setTimeout(proxyRead.retry, 1000)
    return () => clearTimeout(timer)
  }, [proxyKnown, proxyBusy, proxyStatus.state, proxyRead.retry])

  useEffect(() => {
    window.redlog.browser.detect().then(setDetected).catch(() => setDetected(null))
  }, [])

  const patch = (delta: Partial<typeof b>): void => {
    setConfig({ ...config, browser: { ...b, ...delta } })
  }

  const commitPort = (port: number): void => {
    setConfig({
      ...config,
      httpCapture: { ...httpCapture, port },
      browser: {
        ...b,
        proxy: followCaptureEndpoint(b.proxy, { host: listenHost, port: httpCapture.port }, { host: listenHost, port })
      }
    })
  }

  const toggleCapture = async (): Promise<void> => {
    if (proxyRead.state.phase === 'failed') { proxyRead.retry(); return }
    if (!proxyKnown || proxyBusy || proxyStatus.state === 'starting') return
    setProxyBusy(true)
    setProxyActionError(null)
    try {
      if (proxyStatus.state === 'running') {
        const { staleTerminals: stale, ...stopped } = await window.redlog.httpCapture.stop()
        proxyRead.update(() => stopped)
        setStaleTerminals(stale ?? 0)
      } else {
        setStaleTerminals(0)
        const started = await window.redlog.httpCapture.start()
        proxyRead.update(() => started)
      }
    } catch (error) {
      setProxyActionError(error instanceof Error ? error.message : String(error))
      // A rejected reply does not prove the action never happened. Read the
      // actual process state before offering the next action; never replay it.
      proxyRead.retry()
    } finally { setProxyBusy(false) }
  }

  return (
    <>
      {/* In the order the page is used. First what is true now and the one
          action on it: is HTTP capture running, where does a browser point,
          is its certificate there. Then where it listens, which is set once.
          Last the browser RedLog can start itself, which an operator with
          their own proxy and browser never needs. They were one group of
          sixteen controls in the order they had been added: the state and
          its switch sat eighth, under two fields about the optional browser. */}
      <FieldGroup title={t('settings.httpCaptureGroup')}>
        <div className="flex items-center gap-2 text-xs">
          <span className={proxyKnown && proxyStatus.state === 'running' ? 'text-redlog-safe' : proxyRead.state.phase === 'failed' || proxyStatus.state === 'failed' || proxyStatus.state === 'unavailable' ? 'text-redlog-danger' : 'text-redlog-text-faint'}>
            {proxyRead.state.phase === 'loading' ? t('common.loading') : !proxyKnown ? t('httpCapture.statusUnknown') : t(`httpCapture.state.${proxyStatus.state}`)}{proxyKnown && proxyStatus.url ? ` · ${proxyStatus.url}` : ''}
          </span>
          <button
            data-testid="http-capture-toggle"
            disabled={proxyBusy || proxyRead.state.phase === 'loading' || (proxyKnown && proxyStatus.state === 'starting')}
            onClick={() => void toggleCapture()}
            className="px-2 py-1 bg-redlog-elevated text-redlog-text rounded hover:bg-redlog-elevated-hover disabled:opacity-40"
          >
            {proxyRead.state.phase === 'failed' ? t('common.retry')
              : proxyRead.state.phase === 'loading' ? t('common.loading')
                : proxyBusy ? t(proxyStatus.state === 'running' ? 'httpCapture.stopping' : 'httpCapture.starting')
                  : proxyStatus.state === 'starting' ? t('httpCapture.starting')
                    : proxyStatus.state === 'running' ? t('httpCapture.stop')
                      : proxyStatus.state === 'failed' || proxyStatus.state === 'unavailable' ? t('common.retry') : t('httpCapture.start')}
          </button>
        </div>
        {proxyKnown && proxyStatus.verificationState && (proxyStatus.verificationEvidence || proxyStatus.verificationState === 'unknown') && (
          <p data-testid="http-verification-history" className="text-xs text-redlog-text-dim">
            {t(`httpVerification.${proxyStatus.verificationState}`)}
            {proxyStatus.verificationEvidence && <> · {proxyStatus.verificationEvidence.clientLabel} · <time dateTime={new Date(proxyStatus.verificationEvidence.verifiedAt).toISOString()}>{formatDateTime(proxyStatus.verificationEvidence.verifiedAt)}</time></>}
          </p>
        )}
        {proxyRead.state.phase === 'failed' && <p role="alert" className="text-xs text-redlog-danger break-all">{proxyRead.state.error}</p>}
        {proxyActionError && <p role="alert" className="text-xs text-redlog-danger break-all">{proxyActionError}</p>}
        {proxyStatus.error && <p className="text-xs text-redlog-danger break-all">{proxyErrorText(proxyStatus, t)}</p>}
        {/* The listener, as Burp shows it: the address to put in your own
            browser's proxy settings. */}
        {proxyKnown && proxyStatus.state === 'running' && proxyStatus.url && (
          <div data-testid="http-capture-listener" className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-redlog-text-dim">{t('settings.proxyListener')}</span>
            <code className="font-mono bg-redlog-bg border border-redlog-border rounded px-2 py-1 text-redlog-text">{listenerOf(proxyStatus.url)}</code>
            <CopyButton text={listenerOf(proxyStatus.url)} />
          </div>
        )}
        {proxyKnown && proxyStatus.state === 'running' && proxyStatus.url && <UpstreamChainCheck proxyUrl={proxyStatus.url} t={t} />}
        {proxyStatus.state !== 'running' && staleTerminals > 0 && (
          <p data-testid="http-capture-stale-terminals" className="text-xs text-redlog-warn">
            {t('httpCapture.staleTerminals', { count: staleTerminals })}
          </p>
        )}
        {proxyStatus.caPath && (
          <>
            <p data-settings-key="httpCapture.caReady" className={`text-xs break-all ${proxyStatus.certReady ? 'text-redlog-text-faint' : 'text-redlog-warn'}`}>
              {proxyStatus.certReady
                ? t('httpCapture.caReady', { path: proxyStatus.caPath })
                : t('httpCapture.caMissing', { path: proxyStatus.caPath })}
            </p>
            {/* Which trust store each kind of tool reads. Reference material, so
                it sits with the setting rather than on the first-run screen,
                where it was four clauses between the operator and a check. */}
            <p className="text-xs text-redlog-text-faint leading-relaxed">{t('httpCapture.caTrustStores')}</p>
            {/* The same by-fingerprint command the first-run step shows beside
                the one that trusts it. This is where an operator comes back to
                at the end of an engagement, and a root CA left behind is the
                longest-lived thing RedLog can leave on a machine. */}
            {proxyStatus.caFingerprint && (
              <div data-testid="http-capture-untrust" className="text-xs space-y-1.5">
                <CaCommand
                  label={t('httpCapture.caTrust')}
                  command={caTrustCommand(proxyStatus.caPath, proxyStatus.caFingerprint, thisOs())}
                  t={t}
                />
                <CaCommand
                  label={t('httpCapture.caUntrust')}
                  command={caUntrustCommand(proxyStatus.caPath, proxyStatus.caFingerprint, thisOs())}
                  t={t}
                />
              </div>
            )}
          </>
        )}
        {afterState}
        {/* What the proxy cannot record, beside the switch that starts it and
            closed until asked for (#6, owner ruling of 2026-12-10). */}
        <details data-testid="http-capture-limits">
          <summary className="min-h-8 cursor-pointer text-xs text-redlog-text content-center">{t('settings.httpCaptureLimits')}</summary>
          <ul className="list-disc pl-5 text-xs text-redlog-text-dim space-y-1">
            <li>{t('settings.httpCaptureLimitsNoProxy')}</li>
            <li>{t('settings.httpCaptureLimitsUntrusted')}</li>
            <li>{t('settings.httpCaptureLimitsHttp3')}</li>
            <li>{t('settings.httpCaptureLimitsDns')}</li>
          </ul>
        </details>
      {/* C3.2: what the proxy keeps of each body. A cut body is marked as cut,
          with its original size; a skipped one leaves its type, size and
          SHA-256 on the event. Neither is silent. In this group, not one of its
          own: the settings page holds its group count (settings-ia). */}
        <p className="text-xs font-semibold text-redlog-text">{t('settings.captureLimitsGroup')}</p>
        <NumberField
          label={t('settings.maxBodyKib')}
          value={Math.round(limits.maxBodyBytes / 1024)}
          min={MIN_BODY_LIMIT_BYTES / 1024}
          max={MAX_BODY_LIMIT_BYTES / 1024}
          onCommit={(kib) => setConfig({ ...config, httpCapture: { ...httpCapture, maxBodyBytes: kib * 1024 } })}
          invalid={t('settings.maxBodyKibInvalid', { min: MIN_BODY_LIMIT_BYTES / 1024, max: MAX_BODY_LIMIT_BYTES / 1024 })}
          pending={t('settings.numberPending')}
          resetKey={config.engagement?.id}
        />
        <p className="text-xs text-redlog-text-faint">{t('settings.maxBodyKibHint')}</p>
        <NumberField
          label={t('settings.skipBinaryKib')}
          value={Math.round(limits.skipBinaryMinBytes / 1024)}
          min={0}
          max={MAX_BODY_LIMIT_BYTES / 1024}
          onCommit={(kib) => setConfig({ ...config, httpCapture: { ...httpCapture, skipBinaryMinBytes: kib === 0 ? 0 : Math.max(kib, MIN_BODY_LIMIT_BYTES / 1024) * 1024 } })}
          invalid={t('settings.skipBinaryKibInvalid', { max: MAX_BODY_LIMIT_BYTES / 1024 })}
          pending={t('settings.numberPending')}
          resetKey={config.engagement?.id}
        />
        <p className="text-xs text-redlog-text-faint">{t('settings.skipBinaryKibHint', { min: MIN_BODY_LIMIT_BYTES / 1024 })}</p>
      </FieldGroup>
      <FieldGroup title={t('settings.httpListenerGroup')}>
        <NumberField
          label={t('settings.httpCapturePort')}
          value={httpCapture.port}
          min={1024}
          max={65535}
          onCommit={commitPort}
          invalid={t('settings.httpCapturePortInvalid')}
          pending={t('settings.numberPending')}
          resetKey={config.engagement?.id}
        />
        <p className="text-xs text-redlog-text-faint">{t('settings.httpCapturePortHint')}</p>
        <Field
          label={t('settings.httpCaptureHost')}
          value={listenHost}
          onChange={(v) => {
            const host = v.trim() || DEFAULT_CAPTURE_HOST
            setConfig({
              ...config,
              httpCapture: { ...httpCapture, listenHost: host },
              browser: {
                ...b,
                proxy: followCaptureEndpoint(b.proxy, { host: listenHost, port: httpCapture.port }, { host, port: httpCapture.port })
              }
            })
          }}
        />
        <p className="text-xs text-redlog-text-faint">{t('settings.httpCaptureHostHint')}</p>
        {/* Binding off loopback is a deliberate, sometimes necessary choice — a
            victim VM or a NAT'd WSL distro cannot reach 127.0.0.1 on this
            machine — and it is also an open proxy on the engagement network.
            Say so where the choice is made, not in a doc. */}
        {exposed && (
          <p data-testid="http-capture-exposed-warning" className="text-xs text-redlog-warn">
            {t('settings.httpCaptureExposedWarning', { host: listenHost })}
          </p>
        )}
        <CheckRow
          checked={httpCapture.routeTerminals === true}
          onChange={(on) => setConfig({ ...config, httpCapture: { ...httpCapture, routeTerminals: on } })}
          label={t('settings.routeTerminals')}
        />
        <p className="text-xs text-redlog-text-faint">{t('settings.routeTerminalsHint')}</p>
        <OwnBrowserSection
          t={t}
          url={proxyKnown && proxyStatus.state === 'running' ? proxyStatus.url ?? null : null}
          caSha1={proxyStatus.caFingerprint?.sha1 ?? null}
          config={config}
          setConfig={setConfig}
        />
      </FieldGroup>
      {afterListener}
      <FieldGroup title={t('settings.browser')}>
        <p className="text-xs text-redlog-text-faint">{t('settings.browserOwnTrafficHint')}</p>
        <BrowserChoice t={t} cfg={b} onChange={(choice) => patch({ choice })} />
        <button
          onClick={async () => {
            const r = await window.redlog.browser.launch()
            if (!r.ok) { toast(launchErrorText(r, t), 'error'); return }
            const said = launchedToast(r)
            toast(t(said.key), said.level)
          }}
          className="px-3 py-1.5 bg-redlog-elevated text-redlog-text text-xs rounded hover:bg-redlog-elevated-hover"
        >
          {t('browser.launch')}
        </button>
        <Field label={t('settings.browserBinary')} value={b.binary} onChange={(v) => patch({ binary: v })} />
        {!b.binary && !b.choice && (
          <p className="text-xs text-redlog-text-faint font-mono break-all">
            {detected ? t('settings.browserDetected', { path: detected }) : t('settings.browserNotFound')}
          </p>
        )}
        <Field label={t('settings.browserStartUrl')} value={b.startUrl} onChange={(v) => patch({ startUrl: v })} />
        <div>
          <CheckRow
            checked={b.isolateProfile}
            onChange={(on) => patch({ isolateProfile: on })}
            label={t('settings.browserIsolate')}
            describedBy={b.isolateProfile ? undefined : profileNoticeId}
          />
          <p id={profileNoticeId} role="status" className="pl-6 text-xs text-redlog-warn empty:sr-only">
            {!b.isolateProfile && t('settings.browserPersonalProfileWarning')}
          </p>
        </div>
        <CheckRow
          checked={b.ignoreCertErrors}
          onChange={(on) => patch({ ignoreCertErrors: on })}
          label={t('settings.browserIgnoreCert')}
        />
        <Field label={t('settings.browserProxy')} value={b.proxy} onChange={(v) => patch({ proxy: v })} />
      </FieldGroup>
    </>
  )
}
