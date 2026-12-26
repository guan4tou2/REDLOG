import { useEffect, useState } from 'react'
import { Field, FieldGroup } from './SettingsShared'
import { Button } from '../Button'
import { confirmGraded } from '../ConfirmDialog'
import type { LocalApiStatus } from '../../../../core/api-prefs'

type T = (key: string, vars?: Record<string, string | number>) => string
type MoveError = 'invalid-port' | 'in-use' | 'not-running' | 'failed'
type Rotation = Awaited<ReturnType<Window['redlog']['localApi']['rotateToken']>>

/** C3.2: a new operator token for the open project. The old one, and the
 *  legacy one from before the upgrade, are refused from then on. Copies
 *  outside this machine stop recording, so the operator confirms that first;
 *  afterwards the page says where the new token is, never the token itself. */
function TokenRotation({ t }: { t: T }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Rotation | null>(null)
  const rotate = async (): Promise<void> => {
    if (busy) return
    const ok = await confirmGraded({
      title: t('settings.localApiRotateTitle'),
      message: t('settings.localApiRotateMessage'),
      level: 'irreversible',
      consequences: [
        t('settings.localApiRotateLocal'),
        t('settings.localApiRotateCopies'),
        t('settings.localApiRotateLost')
      ],
      ackLabel: t('settings.localApiRotateAck'),
      confirmLabel: t('settings.localApiRotateConfirm')
    })
    if (!ok) return
    setBusy(true)
    setResult(null)
    try { setResult(await window.redlog.localApi.rotateToken()) }
    catch { setResult({ ok: false, error: 'failed' }) }
    finally { setBusy(false) }
  }
  return (
    <div className="space-y-2" data-testid="local-api-token">
      <Button size="compact" data-testid="local-api-rotate" aria-disabled={busy} className="aria-disabled:opacity-40"
        onClick={() => { void rotate() }}>{t('settings.localApiRotate')}</Button>
      {result?.ok === true && (
        <div role="status" data-testid="local-api-rotated" className="space-y-1 text-xs text-redlog-text-dim">
          <p>{t('settings.localApiRotated')}</p>
          <p className="font-mono text-redlog-text break-all select-text cursor-text">{result.machineFile}</p>
          <p>{t('settings.localApiRotatedCopy')}</p>
        </div>
      )}
      {result && !result.ok && (
        <p role="alert" data-testid="local-api-rotate-error" className="text-xs text-redlog-danger">
          {t(result.error === 'mirror-failed' ? 'settings.localApiRotateMirrorFailed'
            : result.error === 'no-project' ? 'settings.localApiRotateNoProject' : 'settings.localApiRotateFailed')}
        </p>
      )}
    </div>
  )
}

/** C3.2: where the hooks, the CLI and the plugins reach RedLog on this
 *  machine. The port moves when Move is pressed, not on every keystroke or
 *  blur: a move closes the old listener. Every call starts inside a promise, so
 *  a window whose preload predates it draws the group without the port. */
export function LocalApiGroup({ t, cliPath }: { t: T; cliPath: string | null }): JSX.Element | null {
  const [api, setApi] = useState<LocalApiStatus | null>(null)
  const [draft, setDraft] = useState('')
  const [moving, setMoving] = useState(false)
  const [error, setError] = useState<{ code: MoveError; port: number } | null>(null)
  const [moved, setMoved] = useState<{ port: number; kept: boolean } | null>(null)
  useEffect(() => {
    let live = true
    void Promise.resolve().then(() => window.redlog.localApi.status())
      .then((s) => { if (live) { setApi(s); setDraft(String(s.port)) } }).catch(() => {})
    return () => { live = false }
  }, [])

  const move = async (): Promise<void> => {
    if (!api || moving) return
    setError(null)
    setMoved(null)
    const n = Number(draft)
    if (!/^\d+$/.test(draft) || n < api.minPort || n > api.maxPort) { setError({ code: 'invalid-port', port: n }); return }
    setMoving(true)
    try {
      const r = await window.redlog.localApi.setPort(n)
      setApi(r.status)
      if (r.ok) { setMoved({ port: r.port, kept: r.kept !== false }); setDraft(String(r.port)) } else setError({ code: r.error, port: n })
    } catch {
      setError({ code: 'failed', port: n })
    } finally { setMoving(false) }
  }

  const errorText = !error || !api ? null
    : error.code === 'invalid-port' ? t('settings.localApiPortInvalid', { min: api.minPort, max: api.maxPort })
      : error.code === 'in-use' ? t('settings.localApiPortInUse', { port: error.port, current: api.port })
        : t('settings.localApiMoveFailed', { current: api.port })

  // A heading with nothing under it says nothing: no port to show (a preload
  // without localApi) and no CLI in this build.
  if (!api && !cliPath) return null
  return (
    <FieldGroup title={t('settings.localApi')}>
      {api && (
        <div className="space-y-2" data-testid="local-api-port">
          <div className="flex items-end gap-2">
            <Field label={t('settings.localApiPort')} value={draft} type="number" hint={t('settings.localApiPortHint', { host: api.host })}
              onChange={(v) => { setDraft(v); setError(null); setMoved(null) }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void move() } }} />
            <Button size="compact" data-testid="local-api-move" aria-disabled={moving || draft === String(api.port)}
              className="aria-disabled:opacity-40 mb-px" onClick={() => { if (draft !== String(api.port)) void move() }}>
              {t('settings.localApiMove')}
            </Button>
          </div>
          {errorText && <p role="alert" data-testid="local-api-error" className="text-xs text-redlog-danger">{errorText}</p>}
          {moved !== null && !errorText && (moved.kept
            ? <p role="status" className="text-xs text-redlog-text-dim">{t('settings.localApiMoved', { port: moved.port })}</p>
            : <p role="alert" data-testid="local-api-not-kept" className="text-xs text-redlog-warn">{t('settings.localApiMovedNotKept', { port: moved.port, preferred: api?.preferredPort ?? '' })}</p>)}
          {api.port !== api.preferredPort && moved === null && (
            <p role="status" data-testid="local-api-fallback" className="text-xs text-redlog-warn">
              {t('settings.localApiStartFallback', { preferred: api.preferredPort, port: api.port })}
            </p>
          )}
        </div>
      )}
      {api && <TokenRotation t={t} />}
      {cliPath && (
        <div className="space-y-1">
          <p className="text-xs text-redlog-text-dim">{t('settings.cli')}</p>
          <p className="text-xs text-redlog-text font-mono break-all select-text cursor-text" data-testid="cli-command">{`node "${cliPath}" help`}</p>
          <p className="text-xs text-redlog-text-faint">{t('settings.cliHint')}</p>
        </div>
      )}
    </FieldGroup>
  )
}
