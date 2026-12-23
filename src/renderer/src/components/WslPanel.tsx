import { useState } from 'react'
import { useRevalidateOnFocus } from '../hooks/useRevalidateOnFocus'
import { useReadState } from '../lib/readState'
import { RecordTerminalFlow, type RecordTarget } from './RecordTerminalFlow'
import { RuntimePreparation } from './CapturePreparation'
import { SectionLabel } from './SectionLabel'
import { Button } from './Button'
import { toast } from './Toast'
import { IconButton } from './IconButton'
import type { WslDiagnosticResult } from '../../../preload/api-contract'

interface WslPanelProps {
  t: (key: string, vars?: Record<string, string | number>) => string
}

export default function WslPanel({ t }: WslPanelProps): JSX.Element {
  const [connecting, setConnecting] = useState<RecordTarget | null>(null)
  const [preparing, setPreparing] = useState(false)
  const read = useReadState(async () => {
    const [distros, networkMode] = await Promise.all([window.redlog.wsl.listDistros(), window.redlog.wsl.getNetworkMode()])
    return { distros, networkMode }
  })
  const distros = read.state.value?.distros ?? []
  const networkMode = read.state.value?.networkMode
  const refresh = read.retry
  useRevalidateOnFocus(refresh)
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [diagnostics, setDiagnostics] = useState<WslDiagnosticResult | null>(null)

  const handleUninstall = async (distro: string, shell: 'bash' | 'zsh'): Promise<void> => {
    setConnecting(null)
    const key = `${distro}-${shell}-uninstall`
    setActionBusy(key)
    try {
      const result = await window.redlog.wsl.uninstallHook(distro, shell)
      if (result.success) {
        toast(t('settings.wsl.hookUninstalled', { distro, shell }), 'success')
        await refresh()
      } else {
        toast(t('settings.wsl.hookUninstallFailed', { distro }), {
          type: 'error',
          why: t('settings.wsl.hookUninstallFailedWhy'),
          detail: result.message,
          action: { label: t('common.retry'), onClick: () => { void handleUninstall(distro, shell) } }
        })
      }
    } catch (e) {
      toast(t('settings.wsl.hookUninstallFailed', { distro }), {
        type: 'error',
        why: t('settings.wsl.distroUnreachableWhy'),
        detail: String((e as Error)?.message ?? e),
        action: { label: t('common.retry'), onClick: () => { void handleUninstall(distro, shell) } }
      })
    }
    setActionBusy(null)
  }

  const handleDiagnose = async (distro: string): Promise<void> => {
    const key = `${distro}-diag`
    setActionBusy(key)
    try {
      const result = await window.redlog.wsl.runDiagnostics(distro)
      setDiagnostics(result)
    } catch (e) {
      toast(t('settings.wsl.diagnosticsFailed', { distro }), {
        type: 'error',
        why: t('settings.wsl.distroUnreachableWhy'),
        detail: String((e as Error)?.message ?? e),
        action: { label: t('common.retry'), onClick: () => { void handleDiagnose(distro) } }
      })
    }
    setActionBusy(null)
  }

  if (read.state.phase === 'failed' && !read.state.value) return <div role="alert" className="space-y-2 text-xs">
    <p>{t('settings.wsl.readFailed')}</p>
    <p className="break-words">{read.state.error}</p>
    <Button level="secondary" onClick={refresh}>{t('common.retry')}</Button>
  </div>

  if (read.state.phase === 'loading' && !read.state.value) {
    return (
      <div className="space-y-2">
        <SectionLabel>{t('settings.wsl.title')}</SectionLabel>
        <p className="text-xs text-redlog-text-dim">{t('common.loading')}</p>
      </div>
    )
  }

  // If no distros found, show a minimal message
  if (distros.length === 0) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <SectionLabel>{t('settings.wsl.title')}</SectionLabel>
          <Button level="secondary" onClick={refresh}>{t('settings.wsl.refresh')}</Button>
        </div>
        <p className="text-xs text-redlog-text-dim">{t('settings.wsl.noDistros')}</p>
      </div>
    )
  }

  const hookStatusLabel = (status: 'installed' | 'not-installed' | 'no-shell'): string => {
    switch (status) {
      case 'installed': return t('settings.wsl.installed')
      case 'not-installed': return t('settings.wsl.notInstalled')
      case 'no-shell': return t('settings.wsl.noShell')
    }
  }

  const hookStatusColor = (status: 'installed' | 'not-installed' | 'no-shell'): string => {
    switch (status) {
      case 'installed': return 'bg-redlog-safe/12 text-redlog-safe'
      case 'not-installed': return 'bg-redlog-elevated text-redlog-text-dim'
      case 'no-shell': return 'bg-redlog-elevated/50 text-redlog-text-faint'
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <SectionLabel>{t('settings.wsl.title')}</SectionLabel>
        <Button level="secondary" onClick={refresh}>{t('settings.wsl.refresh')}</Button>
      </div>

      {read.state.phase === 'loading' && <p role="status" className="text-xs">{t('common.loading')}</p>}
      {read.state.phase === 'failed' && <div role="alert" className="text-xs space-y-2">
        <p>{t('settings.wsl.readFailed')}</p><p className="break-words">{read.state.error}</p>
        <Button level="quiet" onClick={refresh}>{t('common.retry')}</Button>
      </div>}
      {/* Network mode banner */}
      {networkMode === 'mirrored' && (
        <div className="px-3 py-2 rounded border border-redlog-safe/50 bg-redlog-safe/12 text-xs text-redlog-safe">
          {t('settings.wsl.networkMirrored')}
        </div>
      )}
      {networkMode === 'nat' && (
        <div className="px-3 py-2 rounded border border-redlog-warn/50 bg-redlog-warn/12 space-y-1">
          <p className="text-xs text-redlog-warn">{t('settings.wsl.networkNat')}</p>
          <p className="text-xs text-redlog-warn/80">{t('settings.wsl.natFix')}</p>
        </div>
      )}
      {networkMode === 'not-configured' && (
        <div className="px-3 py-2 rounded border border-redlog-warn/50 bg-redlog-warn/12 space-y-1">
          <p className="text-xs text-redlog-warn/80">{t('settings.wsl.networkNotConfigured')}</p>
          <p className="text-xs text-redlog-warn/70">{t('settings.wsl.natFix')}</p>
        </div>
      )}

      {/* Distro cards */}
      <div className="space-y-2">
        {distros.map((distro) => {
          const isStopped = distro.state !== 'Running'
          return (
            <div
              key={distro.name}
              className={`rounded border ${
                isStopped
                  ? 'border-redlog-border bg-redlog-surface/30 opacity-75'
                  : 'border-redlog-border bg-redlog-surface/50'
              }`}
            >
              <div className="p-3">
                {/* Header: name, state badge, default badge */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-medium text-redlog-text">{distro.name}</span>
                  <span className={`text-xs px-1.5 py-0.5 rounded ${
                    distro.state === 'Running'
                      ? 'bg-redlog-safe/12 text-redlog-safe'
                      : 'bg-redlog-elevated text-redlog-text-dim'
                  }`}>
                    {distro.state === 'Running' ? t('settings.wsl.running') : t('settings.wsl.stoppedBadge')}
                  </span>
                  {distro.isDefault && (
                    <span className="text-xs bg-redlog-elevated text-redlog-text-dim px-1.5 py-0.5 rounded">
                      {t('settings.wsl.default')}
                    </span>
                  )}
                  <span className="text-xs text-redlog-text-faint">WSL {distro.version}</span>
                </div>

                {/* Stopped message */}
                {isStopped && (
                  <p className="text-xs text-redlog-text-dim mt-2">{t('settings.wsl.stopped')}</p>
                )}

                {/* Shell hook status and controls for running distros */}
                {!isStopped && (
                  <div className="mt-2 space-y-1.5">
                    {/* Detected shells */}
                    {distro.shells.length > 0 && (
                      <p className="text-xs text-redlog-text-dim">
                        Shells: {distro.shells.join(', ')}
                      </p>
                    )}

                    {/* Hook status per shell */}
                    {(['bash', 'zsh'] as const).map((shell) => {
                      const status = distro.hookStatus[shell]
                      if (status === 'no-shell') return null
                      const uninstallKey = `${distro.name}-${shell}-uninstall`
                      return (
                        <div key={shell} className="flex items-center gap-2">
                          <span className="text-xs text-redlog-text-dim w-10">{shell}</span>
                          <span className={`text-xs px-1.5 py-0.5 rounded ${hookStatusColor(status)}`}>
                            {hookStatusLabel(status)}
                          </span>
                          <button
                              disabled={actionBusy !== null || read.state.phase !== 'loaded'}
                              onClick={() => { setConnecting({ kind: 'wsl', distro: distro.name, shell, label: `WSL ${distro.name} ${shell}` }); setPreparing(false) }}
                              className="min-h-8 px-2.5 py-1 text-xs rounded bg-redlog-elevated text-redlog-text hover:bg-redlog-elevated-hover disabled:opacity-50"
                            >
                              {status === 'installed' ? t('settings.shellVerify') : t('settings.shellConnect')}
                            </button>
                          {status === 'installed' && (
                            <button
                              disabled={actionBusy === uninstallKey}
                              onClick={() => handleUninstall(distro.name, shell)}
                              className="px-2.5 py-0.5 text-xs rounded bg-redlog-elevated text-redlog-text-dim hover:bg-redlog-danger/12 hover:text-redlog-danger disabled:opacity-50"
                            >
                              {actionBusy === uninstallKey ? '...' : t('settings.wsl.uninstall')}
                            </button>
                          )}
                        </div>
                      )
                    })}

                    {/* Diagnose button */}
                    <div className="pt-1">
                      <button
                        disabled={actionBusy === `${distro.name}-diag`}
                        onClick={() => handleDiagnose(distro.name)}
                        className="px-2.5 py-1 text-xs rounded bg-redlog-elevated text-redlog-text hover:bg-redlog-elevated-hover disabled:opacity-50"
                      >
                        {actionBusy === `${distro.name}-diag` ? '...' : t('settings.wsl.diagnose')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {connecting && !preparing && <RecordTerminalFlow key={connecting.label} target={connecting}
        onInstalled={refresh} onPrepare={() => setPreparing(true)} />}
      {preparing && <RuntimePreparation onClose={() => setPreparing(false)} />}
      {/* Diagnostics result panel */}
      {diagnostics && (
        <div className="rounded border border-redlog-border bg-redlog-surface/50 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-medium text-redlog-text">
              {t('settings.wsl.diagTitle', { distro: diagnostics.distro })}
            </h4>
            <IconButton
              label={t('common.close')}
              onClick={() => setDiagnostics(null)}
              className="text-xs text-redlog-text-dim hover:text-redlog-text"
            >
              ×
            </IconButton>
          </div>
          <div className="space-y-1">
            {diagnostics.checks.map((check, i) => (
              <div key={i} data-testid={`wsl-check-${check.status}`} className="flex items-start gap-2 text-xs">
                <span
                  aria-hidden
                  className={`shrink-0 w-4 text-center ${
                    check.status === 'pass' ? 'text-redlog-safe'
                      : check.status === 'fail' ? 'text-redlog-danger'
                      : 'text-redlog-warn'
                  }`}
                >
                  {check.status === 'pass' ? '✓' : check.status === 'fail' ? '✗' : '!'}
                </span>
                <span className="sr-only">{t(`settings.wsl.status.${check.status}`)}</span>
                <span className="text-redlog-text-dim">{check.name}:</span>
                <span className="text-redlog-text">{check.message}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
