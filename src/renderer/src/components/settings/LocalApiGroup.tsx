import { useEffect, useState } from 'react'
import { Field, FieldGroup } from './SettingsShared'
import { Button } from '../Button'
import type { LocalApiStatus } from '../../../../core/api-prefs'

type T = (key: string, vars?: Record<string, string | number>) => string
type MoveError = 'invalid-port' | 'in-use' | 'not-running' | 'failed'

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
