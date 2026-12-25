import { useState, useEffect, useRef, useCallback } from 'react'
import { Button, FIELD_FOCUS_RING } from '../Button'
import type { ConfigState } from './SettingsShared'
import { SourceLastSeen } from './SourceLastSeen'
import { CheckRow } from './CheckRow'
import { useCaptureHealth } from '../../lib/useCaptureHealth'
import { confirmOfficialAgentRemoval, useOfficialAgentMutation } from '../../lib/useOfficialAgentMutation'
import { landOnSourceRow, SOURCE_ROW } from '../../lib/sourceRow'
import type { OfficialAgentPlugin } from '../../../../core/plugins/official-agents'
import type { AgentKind, AgentCaptureSourceConfig } from '../../../../core/agent-capture-policy'
import { addWorkPath } from '../../../../core/agent-capture-policy'
import { visibleInterval } from '../../lib/visibleInterval'
import type { CaptureSourceInfo } from '../../../../preload/api-contract'

type T = (key: string, vars?: Record<string, string | number>) => string
type Source = { id: string; label: string; root: string; detected: boolean }
type BridgeStatus = Awaited<ReturnType<typeof window.redlog.agents.causeBridge>>

/** #15: the opt-in scope guard. Off by default: RedLog only observes, and
 *  an out-of-scope target is a HUD warning. On, Claude Code asks RedLog before
 *  each Bash or WebFetch call and a target the scope does not hold is refused.
 *  The second box says what happens when RedLog cannot answer. */
function ScopeGuardRow({ t, mode, disabled, onMode }: { t: T; mode: BridgeStatus['guard'] | null; disabled: boolean; onMode: (mode: BridgeStatus['guard']) => void }): JSX.Element {
  const on = mode === 'open' || mode === 'strict'
  return <div data-testid="agent-scope-guard" data-mode={mode ?? 'loading'} className="space-y-1 pt-1">
    <CheckRow inputTestId="agent-scope-guard-toggle" checked={on} disabled={disabled}
      onChange={(next) => onMode(next ? 'open' : 'off')} label={t('settings.agents.scopeGuard')} describedBy="agent-scope-guard-note" />
    <p id="agent-scope-guard-note" className="text-xs text-redlog-text-dim break-words">{t('settings.agents.scopeGuardNote')}</p>
    {on && <div className="pl-6">
      <CheckRow inputTestId="agent-scope-guard-strict" checked={mode === 'strict'} disabled={disabled}
        onChange={(next) => onMode(next ? 'strict' : 'open')} label={t('settings.agents.scopeGuardStrict')} describedBy="agent-scope-guard-strict-note" />
      <p id="agent-scope-guard-strict-note" className="text-xs text-redlog-text-dim break-words">
        {t(mode === 'strict' ? 'settings.agents.scopeGuardStrictOn' : 'settings.agents.scopeGuardStrictOff')}
      </p>
    </div>}
  </div>
}

/** #15: the Claude Code cause bridge. Machine-wide hooks in Claude Code's own
 *  settings, so the row says where they go; it is not a project setting. */
function CauseBridgeRow({ t }: { t: T }): JSX.Element {
  const [status, setStatus] = useState<BridgeStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    Promise.resolve().then(() => window.redlog.agents.causeBridge())
      .then((next) => { if (live) setStatus(next) })
      .catch((e: unknown) => { if (live) setError(String((e as Error)?.message ?? e)) })
    return () => { live = false }
  }, [])
  const fail = (e: unknown): void => setError(String((e as Error)?.message ?? e))
  const change = async (on: boolean): Promise<void> => {
    setBusy(true); setError(null)
    try { setStatus(await window.redlog.agents.setCauseBridge(on)) } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const guard = async (mode: BridgeStatus['guard']): Promise<void> => {
    setBusy(true); setError(null)
    try { setStatus(await window.redlog.agents.setScopeGuard(mode)) } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const unsupported = status?.supported === false
  return <div data-testid="agent-cause-bridge" data-state={status?.state ?? 'loading'} className="space-y-1">
    <CheckRow inputTestId="agent-cause-bridge-toggle" checked={status?.state === 'on'}
      disabled={!status || busy || unsupported || !!status.error}
      onChange={(next) => void change(next)} label={t('settings.agents.causeBridge')} describedBy="agent-cause-bridge-note" />
    <p id="agent-cause-bridge-note" className="text-xs text-redlog-text-dim break-words">
      {unsupported ? t('settings.agents.causeBridgeUnsupported') : t('settings.agents.causeBridgeNote', { path: status?.settingsPath ?? '~/.claude/settings.json' })}
    </p>
    {status?.state === 'partial' && !error && <p role="status" className="text-xs text-redlog-warn">{t('settings.agents.causeBridgePartial')}</p>}
    <ScopeGuardRow t={t} mode={status?.guard ?? null} disabled={!status || busy || unsupported || !!status.error} onMode={(m) => void guard(m)} />
    {(error ?? status?.error) && <p role="alert" className="text-xs text-redlog-danger break-words">
      {t('settings.agents.causeBridgeError')} <span className="font-mono">{error ?? status?.error}</span>
    </p>}
  </div>
}


// One source entry, one place.
//
// #435: the operator should be able to read a source's whole story from the
// row that describes it — is the integration installed on this machine, is it
// recording for THIS project, what it reads, when it last delivered, and what
// to do next when it is not. The three facts that used to live in three
// different screens (this panel, Plugins, the capture-health card) are now
// told here, in the health card's own vocabulary, with the recovery action
// next to the sentence that says something is wrong.
function AgentRow({ item, source, status, config, setConfig, t, onOpenPlugins, onInstalled, focused, health, sessions }: {
  item: OfficialAgentPlugin; source?: Source; config: ConfigState; setConfig: (c: ConfigState) => void; t: T
  /** The loaded plugin's status, or undefined when none is loaded. */
  status?: string
  /** #138 S2: install, update, restore and removal happen on this row, through
   *  the IPC and the removal dialog the Plugins page uses. What is left for
   *  that page is a decision this row must not make for the operator: an
   *  integration waiting for its permissions to be reviewed. */
  onOpenPlugins?: (pluginId: string) => void
  /** Re-read what main says after an install, so this row redraws as installed. */
  onInstalled: () => Promise<void>
  focused: boolean
  sessions: Array<{ sessionId: string; cwd?: string; recording: boolean }>
  health?: CaptureSourceInfo
}): JSX.Element {
  const latest = useRef(config); latest.current = config
  const [error, setError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const { pending, mutate } = useOfficialAgentMutation(t)
  const active = status === 'active'
  /** Install, update and restore are one call: main writes the current
   *  integration over what is there. None of them authorizes this project. */
  const install = async (): Promise<void> => {
    setError(null)
    const outcome = await mutate('install', item.agentKind, source?.label ?? item.name, onInstalled)
    if (!outcome.ok) setError(`${outcome.title}: ${outcome.detail}`)
  }
  const remove = async (): Promise<void> => {
    if (!await confirmOfficialAgentRemoval(t)) return
    setError(null)
    const outcome = await mutate('uninstall', item.agentKind, source?.label ?? item.name, onInstalled)
    if (!outcome.ok) setError(`${outcome.title}: ${outcome.detail}`)
  }
  const busy = pending !== null
  const removeButton = <Button level="secondary" type="button" data-testid={`agent-remove-${item.agentKind}`} disabled={busy} onClick={() => void remove()}>{t('settings.agents.removeCapture')}</Button>
  const [manualPath, setManualPath] = useState('')
  const [manualSource, setManualSource] = useState('')
  const value = config.agentTailer?.sources?.[item.agentKind] ?? {}
  const paths = value.workPaths ?? []
  const authorized = value.installationId === item.installationId && !!item.installationId
  const scopeChanged = typeof value.scopeChangedAt === 'number'
  // Recording for this project is the operator's intent AND a live plugin —
  // the health snapshot is not used for it, because it is taken on a poll and
  // would contradict the checkbox the operator just ticked until the next
  // poll. The snapshot answers the older question: when did something last
  // arrive.
  const projectRecording = value.enabled === true && authorized && active
  const update = (next: AgentCaptureSourceConfig): void => {
    const current = latest.current
    setConfig({ ...current, agentTailer: { ...current.agentTailer, sources: { ...current.agentTailer?.sources, [item.agentKind]: next } } })
  }
  /** A scope change stops recording and says so.
   *
   *  The marker is only set when the source WAS recording: widening the range
   *  of something that never recorded is a setup step, not a change of an
   *  agreement, and saying "scope changed" there would be a false alarm.
   *
   *  The current source is read from the latest config rather than from this
   *  render's closure — the pick that changes the scope resolves a promise
   *  later, by which time the row may have re-rendered. */
  const changeScope = (nextPaths: string[]): void => {
    const current = latest.current.agentTailer?.sources?.[item.agentKind] ?? {}
    const wasRecording = current.enabled === true
    update({
      ...current,
      workPaths: nextPaths,
      enabled: false,
      startedAt: undefined,
      scopeChangedAt: wasRecording ? Date.now() : undefined
    })
  }
  const pick = async (): Promise<void> => {
    const project = latest.current.engagement.id
    setPicking(true); setError(null)
    try {
      const dir = await window.redlog.hookConfig.pickPath(t('settings.agents.pickWork'))
      if (!dir || latest.current.engagement.id !== project) return
      const current = latest.current.agentTailer?.sources?.[item.agentKind] ?? {}
      if (!current.workPaths?.includes(dir)) changeScope([...(current.workPaths ?? []), dir])
    } catch (e) { setError(String((e as Error).message ?? e)) } finally { setPicking(false) }
  }
  /** Manual working-directory entry, for paths the native picker cannot open
   *  — a `\\wsl.localhost\...` share on Windows is the case that got this
   *  field. Same changeScope semantics as the picker: a widened range stops
   *  recording until confirmed. */
  const addManualPath = (): void => {
    const current = latest.current.agentTailer?.sources?.[item.agentKind] ?? {}
    const nextPaths = addWorkPath(current.workPaths ?? [], manualPath)
    if (nextPaths.length === (current.workPaths ?? []).length) {
      setError(manualPath.trim() ? t('settings.agents.pathAlreadyAdded') : t('settings.agents.pathRequired'))
      setManualPath('')
      return
    }
    setError(null)
    changeScope(nextPaths)
    setManualPath('')
  }
  const applyManualSource = (): void => {
    const root = manualSource.trim()
    if (!root) { setError(t('settings.agents.pathRequired')); return }
    const current = latest.current.agentTailer?.sources?.[item.agentKind] ?? {}
    if (root === (current.sourceRoot ?? source?.root)) {
      setError(t('settings.agents.sourceUnchanged'))
      setManualSource('')
      return
    }
    setError(null)
    update({ ...current, sourceRoot: root, enabled: false, startedAt: undefined, scopeChangedAt: current.enabled ? Date.now() : undefined })
    setManualSource('')
  }
  const pickSource = async (): Promise<void> => {
    const project = latest.current.engagement.id
    setPicking(true); setError(null)
    try {
      const root = await window.redlog.hookConfig.pickPath(t('settings.agents.changeSource'))
      if (!root || latest.current.engagement.id !== project) return
      const current = latest.current.agentTailer?.sources?.[item.agentKind] ?? {}
      if (root !== (current.sourceRoot ?? source?.root)) update({ ...current, sourceRoot: root, enabled: false, startedAt: undefined, scopeChangedAt: current.enabled ? Date.now() : undefined })
    } catch (e) { setError(String((e as Error).message ?? e)) } finally { setPicking(false) }
  }
  const root = value.sourceRoot ?? source?.root
  const rowRef = useRef<HTMLElement | null>(null)
  // Spec 066 FR-021: arriving from an integration's detail lands on this row.
  useEffect(() => { if (focused) landOnSourceRow(rowRef.current) }, [focused])
  return <section ref={rowRef} tabIndex={-1} aria-label={source?.label ?? item.name} data-testid={`agent-source-${item.agentKind}`} data-source-id={`agent-${item.agentKind}`} data-detected={source?.detected ? 'true' : 'false'} className={`py-4 space-y-3 min-w-0 ${SOURCE_ROW}`}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <strong className="text-sm text-redlog-text">{source?.label ?? item.name}</strong>
      {item.state === 'installed' && active ? <CheckRow
        inputTestId={`agent-enabled-${item.agentKind}`}
        checked={projectRecording}
        disabled={picking || !paths.length}
        onChange={(next) => update({ ...value, enabled: next, installationId: item.installationId, startedAt: next ? Date.now() : value.startedAt, scopeChangedAt: undefined })}
        label={t(scopeChanged ? 'settings.agents.confirmScope' : 'settings.agents.enableProject')}
      /> : item.state === 'not-installed' ? <Button level="secondary" type="button" data-testid={`agent-install-${item.agentKind}`} disabled={busy} onClick={() => void install()}>{t('settings.agents.installCapture')}</Button>
      : item.state === 'update-available' ? <span className="flex flex-wrap gap-2">
        <Button level="secondary" type="button" data-testid={`agent-update-${item.agentKind}`} disabled={busy} onClick={() => void install()}>{t('settings.agents.updateCapture')}</Button>
        {removeButton}
      </span>
      : item.state === 'installed' && status === 'disabled' ? <Button level="secondary" type="button" data-testid={`agent-restore-${item.agentKind}`} disabled={busy} onClick={() => void install()}>{t('settings.agents.restoreCapture')}</Button>
      : item.state === 'installed' ? <Button level="secondary" type="button" data-testid={`agent-manage-${item.agentKind}`} disabled={!onOpenPlugins} onClick={() => onOpenPlugins?.(item.pluginId)}>{t('settings.agents.manageOnPlugins')}</Button>
      : <Button level="quiet" type="button" data-testid={`agent-open-folder-${item.agentKind}`} onClick={() => { void window.redlog.plugins.openFolder() }}>{t('plugins.openFolder')}</Button>}
    </div>
    {(item.state === 'conflict' || item.state === 'error') && <div className="space-y-1 text-xs">
      <p role="alert" className="text-redlog-danger break-words">{item.error}</p>
      <p className="text-redlog-text-dim">{t('plugins.integration.conflictHint')}</p>
    </div>}
    {health?.lastError && <p role="alert" className="text-xs text-redlog-danger break-words">{health.lastError.message}</p>}
    {item.state === 'installed' && <>
      {scopeChanged && <p role="status" data-testid={`agent-scope-changed-${item.agentKind}`} className="text-xs text-redlog-warn">{t('settings.agents.scopeChanged')}</p>}
      <div className="space-y-2">
        {paths.length > 0 && <ul aria-label={t('settings.agents.projectWork')} className="space-y-1">{paths.map(dir => <li key={dir} className="flex flex-wrap items-center gap-2 text-xs"><span className="min-w-0 flex-1 break-all font-mono">{dir}</span><Button level="secondary" type="button" disabled={picking} aria-label={t('settings.agents.removeWork', { path: dir })} onClick={() => changeScope(paths.filter(p => p !== dir))}>{t('settings.agents.removeDirectory')}</Button></li>)}</ul>}
        <Button level="secondary" type="button" data-testid={`agent-add-path-${item.agentKind}`} disabled={picking} onClick={() => void pick()}>{t('settings.agents.pickWork')}</Button>
        <div className="flex flex-wrap items-center gap-2">
          <input type="text" data-testid={`agent-path-input-${item.agentKind}`} aria-label={t('settings.agents.workPathPlaceholder')} placeholder={t('settings.agents.workPathPlaceholder')} value={manualPath} onChange={(e) => setManualPath(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addManualPath() } }} className={`flex-1 min-w-0 bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs text-redlog-text font-mono focus:border-redlog-accent ${FIELD_FOCUS_RING}`} disabled={picking} />
          <Button level="secondary" type="button" data-testid={`agent-path-add-${item.agentKind}`} disabled={picking || !manualPath.trim()} onClick={addManualPath}>{t('settings.agents.addWork')}</Button>
        </div>
      </div>
      {sessions.length > 0 && <details className="text-xs"><summary className="min-h-8 content-center cursor-pointer text-redlog-text-dim">{t('settings.agents.sessions')} ({sessions.length})</summary><ul className="space-y-2" aria-label={t('settings.agents.sessions')}>{sessions.map(session => {
        const excluded = value.excludedSessions?.includes(session.sessionId) === true
        return <li key={session.sessionId} className="flex flex-wrap items-center gap-2 text-xs">
          <code className="min-w-0 flex-1 break-all">{session.sessionId}</code>
          <span className="text-redlog-text-dim">{t(excluded ? 'settings.agents.sessionExcluded' : session.recording ? 'settings.agents.sessionRecording' : 'settings.agents.sessionPaused')}</span>
          <Button level="secondary" type="button" disabled={picking || !projectRecording} data-testid={`agent-session-${session.sessionId}`} onClick={() => {
            const next = new Set(value.excludedSessions ?? [])
            if (excluded) next.delete(session.sessionId); else next.add(session.sessionId)
            update({ ...value, excludedSessions: [...next], ...(excluded ? { sessionStarts: { ...value.sessionStarts, [session.sessionId]: Date.now() } } : {}) })
          }}>{t(excluded ? 'settings.agents.allowSession' : 'settings.agents.excludeSession')}</Button>
        </li>
      })}</ul></details>}
      {!projectRecording && paths.length > 0 && <p className="text-xs text-redlog-warn">{t('settings.agents.captureBoundary')}</p>}
      <SourceLastSeen source={health} t={t} />
      {item.agentKind === 'claude-code' && <CauseBridgeRow t={t} />}
      <details className="text-xs space-y-2" data-testid={`agent-details-${item.agentKind}`}>
        <summary className="min-h-8 content-center cursor-pointer text-redlog-text-dim">{t('settings.agents.sourceSettings')}</summary>
        <div className="space-y-2 pt-2">
          <p className="text-redlog-text-dim">{t(source?.detected ? 'settings.agents.detected' : 'settings.agents.notDetected')}</p>
          <code className="block break-all" data-testid={`agent-root-${item.agentKind}`}>{root}</code>
          <div className="flex flex-wrap gap-2">
            <Button level="secondary" type="button" data-testid={`agent-source-path-${item.agentKind}`} disabled={picking} onClick={() => void pickSource()}>{t('settings.agents.changeSource')}</Button>
            <div className="flex flex-wrap items-center gap-2">
              <input type="text" data-testid={`agent-source-input-${item.agentKind}`} aria-label={t('settings.agents.sourcePathPlaceholder')} placeholder={t('settings.agents.sourcePathPlaceholder')} value={manualSource} onChange={(e) => setManualSource(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyManualSource() } }} className={`flex-1 min-w-0 bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs text-redlog-text font-mono focus:border-redlog-accent ${FIELD_FOCUS_RING}`} disabled={picking} />
              <Button level="secondary" type="button" data-testid={`agent-source-apply-${item.agentKind}`} disabled={picking || !manualSource.trim()} onClick={applyManualSource}>{t('settings.agents.applySource')}</Button>
            </div>
            {value.sourceRoot !== undefined && <Button level="secondary" type="button" disabled={picking} onClick={() => update({ ...value, sourceRoot: undefined, enabled: false, startedAt: undefined, scopeChangedAt: value.enabled ? Date.now() : undefined })}>{t('settings.agents.defaultSource')}</Button>}
            {removeButton}
          </div>
        </div>
      </details>
    </>}
    {error && <p role="alert" className="text-xs text-redlog-danger break-words">{error}</p>}
  </section>
}

export default function AgentsPanel({ t, config, setConfig, onOpenPlugins, focusAgentKind, onFocusHandled }: {
  t: T; config: ConfigState; setConfig: (c: ConfigState) => void
  /** Open the Plugins page on this integration's detail, where its
   *  permissions are reviewed. */
  onOpenPlugins?: (pluginId: string) => void
  /** The row a link from the Plugins page asked for. */
  focusAgentKind?: string | null
  onFocusHandled?: () => void
}): JSX.Element {
  const [items, setItems] = useState<OfficialAgentPlugin[] | null>(null)
  const [sources, setSources] = useState<Source[]>([])
  const [sessions, setSessions] = useState<Array<{ agentKind: string; sessionId: string; cwd?: string; recording: boolean }>>([])
  const [statuses, setStatuses] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  // The same snapshot the dashboard's capture card reads, so the row here and
  // the card there cannot disagree about when a source last delivered.
  const agentSignature = JSON.stringify(config.agentTailer?.sources ?? {})
  const { health } = useCaptureHealth(5_000, agentSignature)
  const load = useCallback(async () => {
    const token = ++generation.current; setError(null)
    try {
      const [catalog, detected, plugins] = await Promise.all([window.redlog.plugins.officialAgents(), window.redlog.agents.sources(Object.fromEntries(Object.entries(config.agentTailer?.sources ?? {}).flatMap(([kind, source]) => source?.sourceRoot ? [[kind, source.sourceRoot]] : []))), window.redlog.plugins.list()])
      if (token !== generation.current) return
      setItems(catalog); setSources(detected); setStatuses(Object.fromEntries((plugins as Array<{ id: string; status: string }>).map(p => [p.id, p.status])))
    } catch (e) { if (token === generation.current) setError(String((e as Error).message ?? e)) }
  }, [config.engagement.id, agentSignature])
  useEffect(() => { void load(); return () => { ++generation.current } }, [load, config.engagement.id, agentSignature])
  useEffect(() => {
    let current = true
    const refresh = async (): Promise<void> => {
      try { const next = await window.redlog.agents.sessions(); if (current) setSessions(next) }
      catch (e) { if (current) { setSessions([]); setError(String((e as Error).message ?? e)) } }
    }
    void refresh()
    const stop = visibleInterval(() => void refresh(), 5_000)
    return () => { current = false; stop() }
  }, [config.engagement.id, agentSignature])
  // Handled once the row has rendered (the effect inside the row scrolls to it).
  useEffect(() => { if (focusAgentKind && items) onFocusHandled?.() }, [focusAgentKind, items])
  // No group title: this panel is the whole of its page, which is named for it.
  return <div className="space-y-2">
    {error && <div role="alert" className="mb-3 text-xs text-redlog-danger"><p>{error}</p><Button level="secondary" type="button" onClick={() => void load()} className="underline">{t('common.retry')}</Button></div>}
    {!items && !error && <p role="status" className="text-xs text-redlog-text-dim">{t('common.loading')}</p>}
    <div data-testid="agent-sources" className="divide-y divide-redlog-border">{items?.map(item => <AgentRow key={item.agentKind} item={item} source={sources.find(s => s.id === item.agentKind)} status={statuses[item.pluginId]} config={config} setConfig={setConfig} t={t} onOpenPlugins={onOpenPlugins} onInstalled={load} focused={focusAgentKind === item.agentKind} sessions={sessions.filter(s => s.agentKind === item.agentKind)} health={health?.sources.find(s => s.id === `agent-${item.agentKind}`)} />)}</div>
    {items?.some(item => item.state === 'installed') && <>
      <CheckRow
        checked={config.agentTailer?.emitThinking ?? false}
        onChange={(next) => setConfig({ ...config, agentTailer: { ...config.agentTailer, emitThinking: next } })}
        label={t('settings.agents.emitThinking')}
      />
      <p data-testid="agent-raw-copy" className="text-xs text-redlog-text-dim">{t('settings.agents.rawCopy')}</p>
    </>}
  </div>
}
