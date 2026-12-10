import { useEffect, useState } from 'react'
import { FieldGroup } from './SettingsShared'
import { CheckRow } from './CheckRow'
import { Button } from '../Button'
import { formatDateTime } from '../../lib/time'
import { runMutation } from '../../lib/mutation'
import type { UpdateStatus } from '../../../../main/services/update-status'

// The version and "check for updates" used to live in the title bar, beside
// the project name. They are read once and pressed almost never, and they were
// taking the strip that holds the evidence verbs — the controls an operator
// reaches for while working (docs/UIUX-STANDARD.md §25.2, question 1).
//
// The version stays selectable: a bug report starts with someone copying it.

type T = (key: string, vars?: Record<string, string | number>) => string

/** What the last check found, in one sentence. A failed or inapplicable check
 *  is never worded as "up to date". Module scope: a component declared inside
 *  another remounts on every render. */
function stateText(s: UpdateStatus, t: T): string {
  const version = s.targetVersion ?? ''
  switch (s.stage) {
    case 'checking': return t('update.state.checking')
    case 'available': return s.unfinished ? t('update.state.unfinished', { version }) : t('update.state.available', { version })
    case 'downloading':
      return s.progress === null ? t('update.state.downloadingUnknown', { version }) : t('update.state.downloading', { version, percent: s.progress })
    case 'ready': return t('update.state.ready', { version })
    case 'installing': return t('update.state.installing')
    case 'failed': return t('update.state.failed')
    case 'unavailable': return s.result === 'airgap' ? t('update.state.airgap') : t('update.state.noInstaller', { version })
    default: return s.result === 'upToDate' ? t('update.state.upToDate') : t('update.state.notChecked')
  }
}

/** How this install is updated. macOS and Linux are by hand, and each says why
 *  and what to do rather than letting a page opening read as an update. */
function methodText(s: UpdateStatus, platform: string, t: T): string {
  if (s.method === 'in-app') return t('update.method.inApp')
  if (platform === 'darwin') return t('update.method.downloadPageMac')
  if (platform === 'linux') return t('update.method.downloadPageLinux')
  return t('update.method.downloadPage')
}

function UpdateBlock({ t }: { t: T }): JSX.Element | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    let live = true
    void window.redlog.app.updateStatus().then((s) => { if (live) setStatus(s) }).catch(() => {})
    const off = window.redlog.app.onUpdateStatus((s) => { if (live) setStatus(s) })
    return () => { live = false; off() }
  }, [])
  if (!status) return null

  const offline = status.offline === true
  const busy = status.stage === 'checking' || status.stage === 'downloading' || status.stage === 'installing'
  const showDownloadPage = !offline && (status.stage === 'failed' || (status.method === 'download-page' && status.stage === 'available')
    || (status.stage === 'unavailable' && status.result === 'noInstaller'))
  const showAirgap = offline || (status.stage === 'unavailable' && status.result === 'airgap')
  const activeUpdate = status.stage === 'downloading' || status.stage === 'ready' || status.stage === 'installing'
  return (
    <div className="space-y-1.5" data-testid="update-block">
      <p className="text-xs text-redlog-text-dim" data-testid="update-method">
        {methodText(status, window.redlog.platform, t)}
        {status.packaged ? '' : ` · ${t('update.devBuild')}`}
      </p>
      <p className="text-sm text-redlog-text" role="status" data-testid="update-state">{showAirgap && !activeUpdate ? t('update.state.airgap') : stateText(status, t)}</p>
      {showAirgap && (
        <p className="text-xs text-redlog-text-faint" data-testid="update-airgap-hint">{t('update.airgapHint')}</p>
      )}
      {status.stage === 'ready' && status.method === 'in-app' && (
        <p className="text-xs text-redlog-text-faint">{t('update.readyHint')}</p>
      )}
      {status.checkedAt !== null && (
        <p className="text-xs text-redlog-text-faint" data-testid="update-checked-at">
          {t('update.checkedAt', { time: formatDateTime(status.checkedAt) })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button level="secondary" disabled={offline || busy} onClick={() => void window.redlog.app.checkForUpdates()} data-testid="update-check">
          {!offline && status.stage === 'checking' ? t('update.checking') : !offline && status.stage === 'failed' ? t('common.retry') : t('settings.checkUpdate')}
        </Button>
        {status.stage === 'downloading' && (
          <Button level="secondary" onClick={() => void window.redlog.app.cancelUpdate()} data-testid="update-cancel">
            {t('update.cancel')}
          </Button>
        )}
        {status.stage === 'ready' && status.method === 'in-app' && (
          <Button level="secondary" onClick={() => void runMutation(() => window.redlog.app.installUpdate(), { failed: t('update.state.failed'), isFailure: () => false })} data-testid="update-install">
            {t('update.installNow')}
          </Button>
        )}
        {showDownloadPage && (
          <Button level="secondary" onClick={() => void window.redlog.app.openExternal(status.releaseUrl)} data-testid="update-open-page">
            {t('update.openDownloadPage')}
          </Button>
        )}
      </div>
    </div>
  )
}

/** The command-line client that ships beside the app. An installed RedLog
 *  cannot run it — its RunAsNode fuse is off — so the line names the
 *  operator's own `node`. The call starts inside a promise: a window whose
 *  preload predates it draws nothing instead of throwing. */
function CliGroup({ t }: { t: T }): JSX.Element | null {
  const [cliPath, setCliPath] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void Promise.resolve().then(() => window.redlog.app.cliPath())
      .then((found) => { if (live) setCliPath(found) }).catch(() => {})
    return () => { live = false }
  }, [])
  if (!cliPath) return null
  return (
    <FieldGroup title={t('settings.cli')}>
      <p className="text-xs text-redlog-text font-mono break-all select-text cursor-text" data-testid="cli-command">{`node "${cliPath}" help`}</p>
      <p className="text-xs text-redlog-text-faint">{t('settings.cliHint')}</p>
    </FieldGroup>
  )
}

export default function AboutPage({ t }: {
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  // The switch is machine-wide and lives in main (a flag file the zsh helper
  // also reads), so it is read from there rather than from project config.
  const [debug, setDebug] = useState<{ enabled: boolean; path: string } | null>(null)
  useEffect(() => { void window.redlog.debug.status().then(setDebug) }, [])
  return (
    <div className="space-y-4">
      <FieldGroup title={t('settings.aboutVersion')}>
        <p className="font-mono text-sm text-redlog-text select-text cursor-text">
          RedLog v{__APP_VERSION__} · {__APP_BUILD__}
        </p>
        <UpdateBlock t={t} />
      </FieldGroup>
      <CliGroup t={t} />
      {debug && (
        <FieldGroup title={t('settings.debugLog')}>
          <CheckRow
            inputTestId="debug-log-toggle"
            checked={debug.enabled}
            onChange={(on) => {
              // Show the choice at once, then take main's word for it: it
              // is the one that owns the flag file.
              setDebug({ ...debug, enabled: on })
              void window.redlog.debug.set(on).then(setDebug, () => window.redlog.debug.status().then(setDebug))
            }}
            label={t('settings.debugLogToggle')}
          />
          <p className="text-xs text-redlog-text-faint">{t('settings.debugLogHint')}</p>
          <p className="text-xs text-redlog-text-faint font-mono break-all select-text cursor-text" data-testid="debug-log-path">{debug.path}</p>
          <div>
            <Button level="secondary" onClick={() => void window.redlog.debug.reveal()}>
              {t('settings.debugLogReveal')}
            </Button>
          </div>
        </FieldGroup>
      )}
    </div>
  )
}
