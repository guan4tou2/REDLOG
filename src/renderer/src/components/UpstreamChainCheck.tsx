import { useEffect, useRef, useState } from 'react'
import { Button, FIELD_FOCUS_RING } from './Button'
import { newVerifyNonce } from '../../../core/http-verify'
import { readChainListener, type ChainCheckResult } from '../../../core/upstream-chain'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** How long a check waits for RedLog's report after the listener replied. */
const REPORT_WAIT_MS = 3_000
/** Burp's and Caido's default listener. */
const DEFAULT_LISTENER = '127.0.0.1:8080'

type Outcome =
  | 'reached' | 'notForwarded' | 'refused' | 'timeout' | 'error'
  | 'format' | 'notLoopback' | 'self' | 'proxyStopped'

function Setting({ label, value }: { label: string; value: string }): JSX.Element {
  return <div className="flex flex-wrap items-center gap-2">
    <span className="min-w-[7rem] text-redlog-text-dim">{label}</span>
    <code className="rounded border border-redlog-border bg-redlog-bg px-2 py-0.5 font-mono text-redlog-text">{value}</code>
  </div>
}

function hostAndPort(url: string): { host: string; port: string } {
  try { const u = new URL(url); return { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port } } catch { return { host: '127.0.0.1', port: '' } }
}

/** The Burp Suite / Caido route (#176): their upstream proxy set to RedLog,
 *  so what they send by themselves is captured too, and one check that sends
 *  a request through their listener and waits for RedLog to report it.
 *  Closed until asked for, beside the listener it points at. */
export function UpstreamChainCheck({ proxyUrl, t }: { proxyUrl: string; t: Translate }): JSX.Element {
  const [open, setOpen] = useState(false)
  return <div className="text-xs">
    <Button level="quiet" size="compact" data-testid="upstream-chain-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      {t('upstreamChain.choice')}
    </Button>
    {open && <div className="mt-2 border-l border-redlog-border pl-3"><ChainGuide {...hostAndPort(proxyUrl)} t={t} /></div>}
  </div>
}

function ChainGuide({ host: proxyHost, port: proxyPort, t }: { host: string; port: string; t: Translate }): JSX.Element {
  const [listener, setListener] = useState(DEFAULT_LISTENER)
  const [checking, setChecking] = useState(false)
  const [outcome, setOutcome] = useState<{ kind: Outcome; listener: string; detail?: string } | null>(null)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])

  const check = async (): Promise<void> => {
    if (checking) return
    const address = listener.trim()
    const read = readChainListener(address)
    if (!read.ok) { setOutcome({ kind: read.reason, listener: address }); return }
    setChecking(true)
    setOutcome(null)
    const nonce = newVerifyNonce()
    // Listen before sending: the addon reports while it answers, which can be
    // before the listener's reply gets back here.
    let resolveReport: () => void = () => {}
    let reached = false
    const report = new Promise<void>((resolve) => { resolveReport = resolve })
    const unsubscribe = window.redlog.httpCapture.onVerify((r) => {
      if (r.nonce === nonce && r.scheme === 'http') { reached = true; resolveReport() }
    })
    try {
      let res: ChainCheckResult
      try { res = await window.redlog.httpCapture.checkChain(nonce, address) }
      catch (e) { res = { result: 'sent', send: { kind: 'error', detail: String((e as Error)?.message ?? e) } } }
      let kind: Outcome
      let detail: string | undefined
      if (res.result === 'invalid') kind = res.reason === 'notLoopback' ? 'notLoopback' : 'format'
      else if (res.result !== 'sent') kind = res.result
      else if (res.send.kind !== 'answered') { kind = res.send.kind; detail = res.send.kind === 'error' ? res.send.detail : undefined }
      else {
        if (!reached) await Promise.race([report, new Promise((r) => setTimeout(r, REPORT_WAIT_MS))])
        kind = reached ? 'reached' : 'notForwarded'
      }
      if (live.current) setOutcome({ kind, listener: address, detail })
    } finally {
      unsubscribe()
      if (live.current) setChecking(false)
    }
  }

  const ok = outcome?.kind === 'reached'
  return <div data-testid="upstream-chain" className="space-y-3">
    <p className="text-redlog-text-dim">{t('upstreamChain.lead')}</p>
    <div data-testid="upstream-chain-burp" className="space-y-1">
      <p className="text-redlog-text">{t('upstreamChain.burpPath')}</p>
      <Setting label={t('upstreamChain.burpDestination')} value="*" />
      <Setting label={t('upstreamChain.burpProxyHost')} value={proxyHost} />
      <Setting label={t('upstreamChain.burpProxyPort')} value={proxyPort} />
    </div>
    <div data-testid="upstream-chain-caido" className="space-y-1">
      <p className="text-redlog-text">{t('upstreamChain.caidoPath')}</p>
      <Setting label={t('upstreamChain.caidoHost')} value={proxyHost} />
      <Setting label={t('upstreamChain.caidoPort')} value={proxyPort} />
    </div>
    <div className="space-y-1">
      <label className="block text-redlog-text-dim">
        {t('upstreamChain.listener')}
        <input data-testid="upstream-chain-listener" value={listener} disabled={checking} spellCheck={false}
          onChange={(e) => { setListener(e.target.value); setOutcome(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void check() } }}
          className={`mt-1 block w-56 rounded border border-redlog-border bg-redlog-bg px-2 py-1 font-mono text-xs text-redlog-text ${FIELD_FOCUS_RING}`} />
      </label>
      <Button level="secondary" data-testid="upstream-chain-check" disabled={checking} onClick={() => { void check() }}>
        {t(checking ? 'upstreamChain.checking' : 'upstreamChain.check')}
      </Button>
      {outcome && <p data-testid="upstream-chain-result" data-outcome={outcome.kind} role={ok ? 'status' : 'alert'}
        className={ok ? 'text-redlog-safe' : 'text-redlog-warn'}>
        {t(`upstreamChain.result.${outcome.kind}`, { listener: outcome.listener, detail: outcome.detail ?? '' })}
      </p>}
    </div>
  </div>
}
