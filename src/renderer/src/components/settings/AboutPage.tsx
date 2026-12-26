import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FieldGroup } from './SettingsShared'
import { CheckRow } from './CheckRow'
import { Button, FIELD_FOCUS_RING } from '../Button'
import { StagedLoading } from '../Feedback'
import { LocalPath } from '../LocalPath'
import { formatDateTime } from '../../lib/time'
import { describeError, initialRead, readFailed, readStarted, readSucceeded, useReadState, type ReadState } from '../../lib/readState'
import type { UpdateStatus } from '../../../../main/services/update-status'

// The version and "check for updates" used to live in the title bar, beside
// the project name. They are read once and pressed almost never, and they were
// taking the strip that holds the evidence verbs — the controls an operator
// reaches for while working (docs/UIUX-STANDARD.md §25.2, question 1).
//
// The version stays selectable: a bug report starts with someone copying it.

type T = (key: string, vars?: Record<string, string | number>) => string

/** This machine's signing key for the open project's operator ID, read only.
 *  The ID and the name are set in Scope and project; the key belongs to this
 *  machine, so its fingerprint is shown here, to compare out of band. A
 *  machine that holds no key for the ID says so; nothing creates one here. */
function SigningKeyBlock({ t }: { t: T }): JSX.Element | null {
  const [key, setKey] = useState<{ operatorId: string | null; fingerprint: string | null } | null>(null)
  const [failed, setFailed] = useState(false)
  // A window whose preload predates the channel has nothing to read; it shows
  // no block rather than an error the operator cannot act on.
  const bridged = typeof window.redlog.operator?.signingKey === 'function'
  useEffect(() => {
    if (!bridged) return
    let live = true
    window.redlog.operator.signingKey().then((k) => { if (live) setKey(k) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [bridged])
  if (!bridged) return null
  return (
    <div data-testid="signing-key" className="mt-3 border-t border-redlog-border pt-2 text-xs">
      <p className="font-semibold text-redlog-text">{t('settings.signingKey')}</p>
      {failed ? <p role="alert" className="text-redlog-danger">{t('settings.signingKeyFailed')}</p>
        : !key ? <p className="text-redlog-text-faint">{t('common.loading')}</p>
        : key.operatorId === null ? <p className="text-redlog-text-faint">{t('settings.signingKeyNoProject')}</p>
        : <>
            <p className="text-redlog-text-dim">{t('settings.signingKeyFor', { id: key.operatorId })}</p>
            {key.fingerprint
              ? <p data-testid="signing-key-fingerprint" className="font-mono text-redlog-text select-text cursor-text [overflow-wrap:anywhere]">{key.fingerprint}</p>
              : <p data-testid="signing-key-none" className="text-redlog-warn">{t('settings.signingKeyNone')}</p>}
          </>}
    </div>
  )
}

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

type UpdateAction = {
  id: 'check' | 'cancel' | 'install' | 'open-page'
  label: string
  failureKey: string
  run: () => Promise<boolean | void>
}

type PendingAction = { action: UpdateAction; status: UpdateStatus }

function sameUpdate(a: UpdateStatus, b: UpdateStatus): boolean {
  return a.stage === b.stage && a.offline === b.offline && a.targetVersion === b.targetVersion
    && a.checkedAt === b.checkedAt && a.unfinished === b.unfinished
}

function UpdateBlock({ t }: { t: T }): JSX.Element {
  const [read, setRead] = useState<ReadState<UpdateStatus>>(initialRead)
  const [attempt, setAttempt] = useState(0)
  const [pending, setPending] = useState<PendingAction | null>(null)
  const [failedAction, setFailedAction] = useState<{ key: string; status: UpdateStatus } | null>(null)
  const running = useRef<PendingAction | null>(null)
  const retryFocused = useRef(false)
  const primary = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (read.phase === 'loading' || !retryFocused.current) return
    retryFocused.current = false
    if (document.activeElement === document.body) primary.current?.focus()
  }, [read.phase])

  useEffect(() => {
    // A bridge getter can return a fresh wrapper on each access. Only a
    // requested retry should restart the subscription and initial read.
    const app = window.redlog.app
    let live = true
    let pushed = false
    setRead(readStarted)
    const accept = (status: UpdateStatus): void => {
      setRead(readSucceeded(status))
      setFailedAction(failure => failure && sameUpdate(failure.status, status) ? failure : null)
    }
    const off = app.onUpdateStatus?.((status) => {
      if (!live) return
      pushed = true
      accept(status)
    })
    void Promise.resolve().then(() => app.updateStatus()).then(
      (status) => { if (live && !pushed) accept(status) },
      (error) => { if (live && !pushed) setRead(prev => readFailed(prev, describeError(error))) }
    )
    return () => { live = false; off?.() }
  }, [attempt])

  const status = read.value
  if (read.phase === 'failed') {
    return (
      <div className="space-y-1.5" data-testid="update-block">
        <p role="alert" className="text-xs text-redlog-text">{t('update.statusFailed')}</p>
        <Button ref={primary} onClick={e => {
          retryFocused.current = document.activeElement === e.currentTarget
          setAttempt(n => n + 1)
        }}>{t('common.retry')}</Button>
      </div>
    )
  }
  if (!status) {
    return <StagedLoading label={t('common.loading')} skeleton={<div className="h-8 rounded bg-redlog-elevated" />} />
  }

  async function runAction(action: UpdateAction, started: UpdateStatus): Promise<void> {
    if (running.current && sameUpdate(running.current.status, started)) return
    const request = { action, status: started }
    running.current = request
    setPending(request)
    setFailedAction(null)
    const reportFailure = (): void => {
      if (running.current === request) setFailedAction({ key: action.failureKey, status: started })
    }
    try {
      if (await action.run() === false) reportFailure()
    } catch {
      reportFailure()
    } finally {
      if (running.current === request) {
        running.current = null
        setPending(null)
      }
    }
  }

  const showAirgap = status.offline === true || (status.stage === 'unavailable' && status.result === 'airgap')
  const activeUpdate = status.stage === 'downloading' || status.stage === 'ready' || status.stage === 'installing'
  const busy = pending !== null && sameUpdate(pending.status, status)
  let text = stateText(status, t)
  if (showAirgap && !activeUpdate) text = t('update.state.airgap')
  else if (busy && pending.action.id === 'check') text = t('update.state.checking')

  const app = window.redlog.app
  const check = {
    id: 'check', label: status.stage === 'failed' ? t('common.retry') : t('settings.checkUpdate'),
    failureKey: 'update.checkFailed', run: () => app.checkForUpdates()
  } satisfies UpdateAction
  const downloadPage = {
    id: 'open-page', label: t('update.openDownloadPage'), failureKey: 'update.openPageFailed',
    run: async () => (await app.openExternal(status.releaseUrl)).ok
  } satisfies UpdateAction

  let action: UpdateAction | null = null
  let otherAction: UpdateAction | null = null
  if (status.stage === 'downloading') {
    action = { id: 'cancel', label: t('update.cancel'), failureKey: 'update.cancelFailed', run: () => app.cancelUpdate() }
  } else if (status.stage === 'ready' && status.method === 'in-app') {
    action = { id: 'install', label: t('update.installNow'), failureKey: 'update.installFailed', run: () => app.installUpdate() }
  } else if (!showAirgap && status.stage !== 'checking' && status.stage !== 'installing') {
    if ((status.method === 'download-page' && status.stage === 'available')
        || (status.stage === 'unavailable' && status.result === 'noInstaller')) {
      action = downloadPage
      otherAction = check
    } else {
      action = check
      if (status.stage === 'failed') otherAction = downloadPage
    }
  }

  function actionButton(choice: UpdateAction, currentStatus: UpdateStatus): JSX.Element {
    return (
      <Button
        ref={choice === action ? primary : undefined}
        disabled={busy}
        onClick={() => void runAction(choice, currentStatus)}
        data-testid={`update-${choice.id}`}
      >
        {choice.label}
      </Button>
    )
  }

  return (
    <div className="space-y-1.5" data-testid="update-block">
      <p className="text-xs text-redlog-text-dim" data-testid="update-method">
        {methodText(status, window.redlog.platform, t)}
        {status.packaged ? '' : ` · ${t('update.devBuild')}`}
      </p>
      <p className="text-sm text-redlog-text" role="status" data-testid="update-state">{text}</p>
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
      {failedAction && sameUpdate(failedAction.status, status) && (
        <p role="alert" className="text-xs text-redlog-text">{t(failedAction.key)}</p>
      )}
      {action && actionButton(action, status)}
      {otherAction && (
        <details className="text-xs">
          <summary className={`w-fit min-h-8 content-center cursor-pointer text-redlog-text-dim ${FIELD_FOCUS_RING}`}>{t('update.otherActions')}</summary>
          {actionButton(otherAction, status)}
        </details>
      )}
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

type DebugPreference = Awaited<ReturnType<Window['redlog']['debug']['status']>>
function validPreference(value: DebugPreference): DebugPreference {
  if (typeof value?.enabled !== 'boolean' || typeof value.path !== 'string') throw Error('Invalid log setting')
  return value
}

function RevealLogFolder({ t }: { t: T }): JSX.Element {
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle')
  const reveal = async (): Promise<void> => {
    if (state === 'pending') return
    setState('pending')
    try { await window.redlog.debug.reveal(); setState('idle') }
    catch { setState('failed') }
  }
  return (
    <>
      <Button type="button" size="compact" level="quiet" aria-disabled={state === 'pending'}
        className="aria-disabled:cursor-wait aria-disabled:opacity-40" onClick={() => void reveal()}>
        {t('settings.debugLogReveal')}
      </Button>
      {state === 'failed' && <p role="alert" className="text-xs text-redlog-danger">{t('preferences.folderFailed')}</p>}
    </>
  )
}

export default function AboutPage({ t }: { t: T }): JSX.Element {
  // The switch is machine-wide and lives in main (a flag file the zsh helper
  // also reads), so it is read from there rather than from project config.
  const { state, retry, update } = useReadState(async () => validPreference(await window.redlog.debug.status()))
  const debug = state.value
  const [saving, setSaving] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState<boolean | null>(null)
  const save = async (on: boolean): Promise<void> => {
    if (!debug || saving) return
    setSaving(true)
    setUnconfirmed(null)
    update(() => ({ ...debug, enabled: on }))
    try {
      const saved = validPreference(await window.redlog.debug.set(on))
      update(() => saved)
      if (saved.enabled !== on) setUnconfirmed(on)
    } catch {
      // The main process may have saved before the response failed.
      update(() => debug)
      setUnconfirmed(on)
      retry()
    } finally { setSaving(false) }
  }
  return (
    <div className="space-y-4">
      <FieldGroup title={t('settings.aboutVersion')}>
        <p className="font-mono text-sm text-redlog-text select-text cursor-text">
          RedLog v{__APP_VERSION__} · {__APP_BUILD__}
        </p>
        {/* Reserve a method line, a status line and the action while the
            status is pending. Longer translations can still grow. */}
        <div className="min-h-[calc(1.25rem+1.6rem+0.75rem+var(--control-h))]">
          <UpdateBlock t={t} />
        </div>
        <SigningKeyBlock t={t} />
      </FieldGroup>
      <CliGroup t={t} />
      <FieldGroup title={t('settings.debugLog')}>
        {state.phase === 'failed' ? (
          <>
            <p role="alert" className="text-xs text-redlog-danger">{t('preferences.logReadFailed')}</p>
            <Button size="compact" onClick={retry}>{t('common.retry')}</Button>
          </>
        ) : !debug ? (
          <StagedLoading label={t('common.loading')} skeleton={<div className="h-8 rounded bg-redlog-elevated" />} />
        ) : (
          <>
            <CheckRow
              inputTestId="debug-log-toggle"
              checked={debug.enabled}
              disabled={saving || state.phase === 'loading'}
              onChange={on => { void save(on) }}
              label={t('settings.debugLogToggle')}
            />
            {state.phase === 'loaded' && unconfirmed !== null && debug.enabled !== unconfirmed && (
              <p role="alert" className="text-xs text-redlog-danger">{t('preferences.saveFailed')}</p>
            )}
            <p className="text-xs text-redlog-text-faint">{t('settings.debugLogHint')}</p>
            <LocalPath path={debug.path} t={t} testId="debug-log-path">
              <RevealLogFolder key={debug.path} t={t} />
            </LocalPath>
          </>
        )}
      </FieldGroup>
    </div>
  )
}
