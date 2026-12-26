import { contextBridge, ipcRenderer as electronIpc, webUtils } from 'electron'
import type { RedLogEvent } from '../core/db/events'
import type { ArtifactAddResponse } from '../core/artifacts'
import type { EventNote } from '../core/db/event-notes'
import type { HudPrefs } from '../core/hud-prefs'
import type { ExportRequest } from '../core/export-plan'
import type { IPStatus, RedLogAPI, TerminalCastState } from './api-contract'
import { liveBatchHub } from './live-batch'
import { refusingInvoke } from '../core/gate-refusal'

// #315 item 9: every invoke goes through here. In a bundle view a `deny`
// channel answers `view-read-only`, and after a breach every channel answers
// `ipc-gate-breached`, in place of its own shape; both reject, so each caller
// meets them on its failure path. The listeners pass through unchanged.
const ipcRenderer = {
  invoke: refusingInvoke((channel: string, ...args: unknown[]) => electronIpc.invoke(channel, ...args)),
  on: (channel: string, listener: (event: Electron.IpcRendererEvent, ...args: any[]) => void) => electronIpc.on(channel, listener), // eslint-disable-line @typescript-eslint/no-explicit-any
  removeListener: (channel: string, listener: (event: Electron.IpcRendererEvent, ...args: any[]) => void) => electronIpc.removeListener(channel, listener), // eslint-disable-line @typescript-eslint/no-explicit-any
  send: (channel: string, ...args: unknown[]) => electronIpc.send(channel, ...args),
}

// One `events:new-batch` listener for every view, merged per 250 ms window.
const liveEvents = liveBatchHub<RedLogEvent>(onBatch => {
  const handler = (_e: Electron.IpcRendererEvent, events: RedLogEvent[]) => onBatch(events)
  ipcRenderer.on('events:new-batch', handler)
  return () => ipcRenderer.removeListener('events:new-batch', handler)
})

// Single source of truth: the bridge is typed against the RedLogAPI contract
// in ./api-contract. Before this, the renderer's env.d.ts was a hand-copied
// mirror of this object and drifted (a method added here but not there, or a
// signature that disagreed, went unnoticed — the renderer just saw `any`).
// Now `tsc` checks this literal against the contract, so the two cannot
// diverge without a typecheck error.
const api: RedLogAPI = {
  platform: process.platform,
  app: {
    checkForUpdates: () => ipcRenderer.invoke('app:checkForUpdates'),
    autoCheckForUpdates: () => ipcRenderer.invoke('app:autoCheckForUpdates') as Promise<void>,
    updateStatus: () => ipcRenderer.invoke('app:updateStatus') as Promise<import('../main/services/update-status').UpdateStatus>,
    cliPath: () => ipcRenderer.invoke('app:cliPath') as Promise<string | null>,
    cancelUpdate: () => ipcRenderer.invoke('app:cancelUpdate') as Promise<boolean>,
    installUpdate: () => ipcRenderer.invoke('app:installUpdate') as Promise<void>,
    takeUpdateOutcome: () => ipcRenderer.invoke('app:takeUpdateOutcome') as Promise<import('../main/services/update-marker').UpdateOutcome | null>,
    onUpdateOutcomeReady: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on('app:updateOutcomeReady', handler)
      return () => ipcRenderer.removeListener('app:updateOutcomeReady', handler)
    },
    onUpdateStatus: (cb: (status: import('../main/services/update-status').UpdateStatus) => void) => {
      const handler = (_e: unknown, status: import('../main/services/update-status').UpdateStatus): void => cb(status)
      ipcRenderer.on('app:updateStatusChanged', handler)
      return () => ipcRenderer.removeListener('app:updateStatusChanged', handler)
    },
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
    setQuitText: (text: Record<string, string>) => ipcRenderer.send('app:setQuitText', text),
    setTrayText: (text: Record<string, string>) => ipcRenderer.send('app:setTrayText', text),
    quit: () => ipcRenderer.send('app:quit')
  },
  debug: {
    status: () => ipcRenderer.invoke('debug:status'),
    set: (on: boolean) => ipcRenderer.invoke('debug:set', on),
    reveal: () => ipcRenderer.invoke('debug:reveal')
  },
  localApi: {
    status: () => ipcRenderer.invoke('localApi:status'),
    setPort: (port: number) => ipcRenderer.invoke('localApi:setPort', port),
    rotateToken: () => ipcRenderer.invoke('localApi:rotateToken')
  },
  ui: {
    // Pops a native menu at the cursor and resolves with the clicked item's id
    // (null if dismissed). Only the renderer knows what a right-click means
    // inside xterm, so it names the entries; the main process owns the actual
    // menu and validates the payload.
    contextMenu: (items: Array<{ id?: string; label?: string; enabled?: boolean; type?: 'separator'; submenu?: unknown[] }>) =>
      ipcRenderer.invoke('ui:contextMenu', items) as Promise<string | null>
  },
  // `navigator.clipboard` is denied by the renderer's permission handler —
  // see src/main/ipc/clipboard.ts. Renderer code goes through lib/clipboard.
  clipboard: {
    writeText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text) as Promise<boolean>,
    readText: () => ipcRenderer.invoke('clipboard:readText') as Promise<string>
  },
  project: {
    list: () => ipcRenderer.invoke('project:list'),
    scopeSummaries: () => ipcRenderer.invoke('project:scopeSummaries'),
    inheritableScope: () => ipcRenderer.invoke('project:inheritableScope'),
    root: () => ipcRenderer.invoke('project:root'),
    availableBytes: () => ipcRenderer.invoke('project:availableBytes'),
    canRestoreIndex: () => ipcRenderer.invoke('project:canRestoreIndex'),
    restoreIndex: () => ipcRenderer.invoke('project:restoreIndex'),
    create: (name: string, initialConfig?: unknown) => ipcRenderer.invoke('project:create', name, initialConfig),
    open: (id: string) => ipcRenderer.invoke('project:open', id),
    cancelOpen: () => ipcRenderer.invoke('project:cancelOpen'),
    onOpenCheck: (cb: (progress: import('../main/ipc/project').OpenCheckProgress) => void) => {
      const handler = (_e: unknown, progress: import('../main/ipc/project').OpenCheckProgress): void => cb(progress)
      ipcRenderer.on('project:openCheck', handler)
      return () => ipcRenderer.removeListener('project:openCheck', handler)
    },
    delete: (id: string) => ipcRenderer.invoke('project:delete', id),
    rename: (id: string, name: string) => ipcRenderer.invoke('project:rename', id, name),
    archive: (id: string) => ipcRenderer.invoke('project:archive', id),
    unarchive: (id: string) => ipcRenderer.invoke('project:unarchive', id),
    backup: (id: string) => ipcRenderer.invoke('project:backup', id),
    recover: (id: string) => ipcRenderer.invoke('project:recover', id),
    restore: () => ipcRenderer.invoke('project:restore'),
    active: () => ipcRenderer.invoke('project:active'),
    close: () => ipcRenderer.invoke('project:close')
  },
  ip: {
    getStatus: () => ipcRenderer.invoke('ip:getStatus'),
    onStatus: (cb: (status: IPStatus) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, s: IPStatus) => cb(s)
      ipcRenderer.on('ip:status', handler)
      return () => ipcRenderer.removeListener('ip:status', handler)
    }
  },
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    save: (config: unknown, opts?: { expectProjectId?: string }) => ipcRenderer.invoke('config:save', config, opts),
    patch: (patch: unknown) => ipcRenderer.invoke('config:patch', patch),
    exportProfile: () => ipcRenderer.invoke('config:exportProfile'),
    importProfile: (opts?: { scopeOnly?: boolean }) => ipcRenderer.invoke('config:importProfile', opts)
  },
  operator: {
    signingKey: () => ipcRenderer.invoke('operator:signingKey')
  },
  redaction: {
    testWords: (text: string, words: string[]) => ipcRenderer.invoke('redaction:testWords', text, words),
    stopped: () => ipcRenderer.invoke('redaction:stopped')
  },
  targetContext: {
    get: () => ipcRenderer.invoke('targetContext:get') as Promise<string | null>,
    set: (target: string | null) => ipcRenderer.invoke('targetContext:set', target) as Promise<{ ok: boolean; target: string | null }>,
    onChange: (cb: (target: string | null) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, target: string | null): void => cb(target)
      ipcRenderer.on('targetContext:changed', handler)
      return () => ipcRenderer.removeListener('targetContext:changed', handler)
    }
  },
  artifacts: {
    add: (title?: string) => ipcRenderer.invoke('artifacts:add', title) as Promise<ArtifactAddResponse | null>,
    // A dropped File's path is only reachable here (contextIsolation); the
    // main process confirms the list with the operator before reading any.
    addDropped: (files: File[], text: { title: string; message: string; confirm: string; cancel: string }) =>
      ipcRenderer.invoke('artifacts:addDropped', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean), text) as Promise<ArtifactAddResponse | null>,
    reveal: (kind: 'artifact' | 'screenshot', file: string) => ipcRenderer.invoke('artifacts:reveal', kind, file) as Promise<boolean>
  },
  agents: {
    sessions: () => ipcRenderer.invoke('agents:sessions') as Promise<Array<{ agentKind: string; sessionId: string; cwd?: string; recording: boolean }>>,
    sources: (roots?: Record<string, string>) => ipcRenderer.invoke('agents:sources', roots) as Promise<Array<{ id: string; label: string; root: string; detected: boolean }>>,
    causeBridge: () => ipcRenderer.invoke('agents:causeBridge') as Promise<import('../core/agent-cause-bridge').CauseBridgeStatus>,
    setCauseBridge: (on: boolean) => ipcRenderer.invoke('agents:setCauseBridge', on) as Promise<import('../core/agent-cause-bridge').CauseBridgeStatus>
  },
  environment: {
    scan: () => ipcRenderer.invoke('environment:scan') as Promise<import('../core/environment-scan').EnvironmentScan>
  },
  hookConfig: {
    get: () => ipcRenderer.invoke('hookConfig:get') as Promise<{ excludedPaths: string[] }>,
    save: (cfg: { excludedPaths?: string[] }) => ipcRenderer.invoke('hookConfig:save', cfg) as Promise<boolean>,
    pickPath: (title?: string) => ipcRenderer.invoke('hookConfig:pickPath', title) as Promise<string | null>
  },
  content: {
    copySaved: (ref: import('../core/content-contract').ContentRef) => ipcRenderer.invoke('content:copySaved', ref) as Promise<import('../core/content-contract').ContentResult<{bytes:number}>>,
    save: (ref: import('../core/content-contract').ContentRef) => ipcRenderer.invoke('content:save', ref) as Promise<import('../core/content-contract').ContentResult<{path:string;bytes:number}|null>>,
    anchor: (req: import('../core/content-contract').ContentAnchorRequest) => ipcRenderer.invoke('content:anchor', req) as Promise<import('../core/content-contract').ContentResult<import('../core/content-contract').ContentAnchor>>,
    resolveAnchor: (req: import('../core/content-contract').ContentAnchor) => ipcRenderer.invoke('content:resolveAnchor', req) as Promise<import('../core/content-contract').ContentResult<{ text: string; offset: number }>>,

    list: (req: { projectId: string; eventId: string }) => ipcRenderer.invoke('content:list', req) as Promise<import('../core/content-contract').ContentResult<import('../core/content-contract').ContentDescriptor[]>>,
    read: (req: import('../core/content-contract').ContentReadRequest) => ipcRenderer.invoke('content:read', req) as Promise<import('../core/content-contract').ContentResult<import('../core/content-contract').ContentWindow>>,
    find: (req: import('../core/content-contract').ContentFindRequest) => ipcRenderer.invoke('content:find', req) as Promise<import('../core/content-contract').ContentResult<import('../core/content-contract').ContentFindResult>>,
    scanPreview: (req: { projectId: string; eventId: string }) => ipcRenderer.invoke('content:scanPreview', req) as Promise<import('../core/content-contract').ContentResult<import('../core/scan-preview').ScanArtifactPreview | null>>
  },
  events: {
    commandEvidence: () => ipcRenderer.invoke('events:commandEvidence') as Promise<{ builtin: boolean; external: boolean }>,
    query: (opts: import('../core/db/events').EventQueryOptions) => ipcRenderer.invoke('events:query', opts),
    queryPage: (opts: import('../core/db/events').EventFilter & { limit?: number; cursor?: string | null; excludeHousekeeping?: boolean }) =>
      ipcRenderer.invoke('events:queryPage', opts) as Promise<{
        items: import('../core/db/events').RedLogEvent[]
        hasMore: boolean
        nextCursor: string | null
      }>,
    queryHttpFlowPage: (opts: import('../core/db/events').HttpFlowQueryOptions) =>
      ipcRenderer.invoke('events:queryHttpFlowPage', opts) as Promise<import('../core/db/events').HttpFlowPage>,
    getCount: (tier: import('../core/db/events').EventTierFilter) => ipcRenderer.invoke('events:getCount', tier),
    // Spec 017: the renderer parses, so a parse failure never crosses the bridge.
    runQuery: (req: import('../core/db/events').EventQueryRequest) =>
      ipcRenderer.invoke('events:runQuery', req) as Promise<import('../core/db/events').EventQueryResult | import('../core/ipc-outcome').ProjectChanged>,
    sourceSessions: (req: import('../core/source-sessions').SourceSessionRequest) => ipcRenderer.invoke('events:sourceSessions', req) as Promise<import('../core/source-sessions').SourceSessionPage | import('../core/ipc-outcome').ProjectChanged>,
    activityPage: (req: import('../core/activity-contract').ActivityRequest) =>
      ipcRenderer.invoke('events:activityPage', req) as Promise<import('../core/activity-contract').ActivityPage | import('../core/ipc-outcome').ProjectChanged>,
    excludeActivityMatches: (req: import('../core/activity-contract').ActivityRequest, matchKey: string) =>
      ipcRenderer.invoke('events:excludeActivityMatches', req, matchKey) as Promise<boolean | import('../core/ipc-outcome').ProjectChanged>,
    activityMembers: (req: import('../core/activity-contract').ActivityMembersRequest) =>
      ipcRenderer.invoke('events:activityMembers', req) as Promise<import('../core/activity-contract').ActivityMembersPage | import('../core/ipc-outcome').ProjectChanged>,
    // Spec 038: the Timeline's total, earlier matches and held-row checks.
    count: (req: import('../core/db/events').EventCountRequest) =>
      ipcRenderer.invoke('events:count', req) as Promise<number>,
    span: (req: import('../core/db/events').EventCountRequest) =>
      ipcRenderer.invoke('events:span', req) as Promise<{ first: number; last: number } | null>,
    matchIds: (req: import('../core/db/events').EventMatchRequest) =>
      ipcRenderer.invoke('events:matchIds', req) as Promise<string[]>,
    toolCounterparts: (keys: import('../core/db/events').ToolPairKey[]) =>
      ipcRenderer.invoke('events:toolCounterparts', keys) as Promise<import('../core/db/events').RedLogEvent[]>,
    toolCauseEvidence: (keys: import('../core/db/events').ToolCauseKey[]) =>
      ipcRenderer.invoke('events:toolCauseEvidence', keys) as Promise<import('../core/db/events').ToolCauseEvidence[]>,
    toolTargets: (eventIds: string[]) =>
      ipcRenderer.invoke('events:toolTargets', eventIds) as Promise<Array<{ eventId: string; target: string }>>,
    distinctAgentTypes: () => ipcRenderer.invoke('events:distinctAgentTypes') as Promise<string[]>,
    aggregateTargets: () => ipcRenderer.invoke('events:aggregateTargets') as Promise<import('../core/db/events').TargetAggregate[]>,
    queryBackgroundHosts: () => ipcRenderer.invoke('http:backgroundHosts') as Promise<import('../core/http-browser-own').BackgroundHostsReply>,
    queryScreenshotPage: (opts: { limit?: number; cursor?: string | null; trigger?: string | null }) =>
      ipcRenderer.invoke('events:queryScreenshotPage', opts) as Promise<{
        items: import('../core/db/events').RedLogEvent[]
        hasMore: boolean
        deletedIds?: string[]
        nextCursor: string | null
      }>,
    distinctHosts: () => ipcRenderer.invoke('events:distinctHosts') as Promise<import('../core/db/events').HostAggregate[]>,
    // Recordings are searched separately from events — see casts:search in
    // main. `status` is not optional decoration: a project whose recordings
    // are still being indexed returns fewer hits than it will in a minute,
    // and this product cannot let that read as "nothing there".
    searchCasts: (query: string, limit?: number) => ipcRenderer.invoke('casts:search', query, limit),
    castIndexStatus: () => ipcRenderer.invoke('casts:status'),
    bodyIndexStatus: () => ipcRenderer.invoke('events:bodyIndexStatus'),
    readCastRange: (castRel: string, off: number, len: number, version?:string) =>
      ipcRenderer.invoke('casts:readRange', castRel, off, len, version),
    queryByFlowId: (flowId: string) => ipcRenderer.invoke('events:queryByFlowId', flowId) as Promise<RedLogEvent[]>,
    streamCompletion: (flowId: string) => ipcRenderer.invoke('events:streamCompletion', flowId) as Promise<import('../core/stream-completion').StreamCompletion | null>,
    commandOutput: (commandId: string) => ipcRenderer.invoke('events:commandOutput', commandId) as Promise<import('../core/db/events').CommandOutputPage>,
    commandEnds: (commandIds: string[]) => ipcRenderer.invoke('events:commandEnds', commandIds) as Promise<RedLogEvent[]>,
    getById: (ids: string[]) => ipcRenderer.invoke('events:getById', ids) as Promise<RedLogEvent[]>,
    /** Which of these rows are cleanup to-dos (UI v2 §13.7), at most 500. */
    cleanupTodoIds: (ids: string[]) => ipcRenderer.invoke('events:cleanupTodoIds', ids) as Promise<string[]>,
    causalChain: (anchorId: string, opts?: { maxDepth?: number; eventLimit?: number }) =>
      ipcRenderer.invoke('events:causalChain', anchorId, opts) as Promise<import('../core/db/events').EventCausalChain>,
    // The main process coalesces burst traffic into one delivery per turn;
    // this merges those into one per 250 ms window (live-batch.ts).
    onNewBatch: (cb: (events: RedLogEvent[]) => void) => liveEvents.subscribe(cb),
    setNote: (eventId: string, note: string) =>
      ipcRenderer.invoke('events:setNote', eventId, note) as Promise<EventNote | null>,
    getNote: (eventId: string) =>
      ipcRenderer.invoke('events:getNote', eventId) as Promise<EventNote | null>,
    annotatedIds: () => ipcRenderer.invoke('events:annotatedIds') as Promise<string[]>,
    pins: () => ipcRenderer.invoke('events:pins') as Promise<import('./api-contract').PinsState>,
    setPinned: (ids: string[], pinned: boolean) =>
      ipcRenderer.invoke('events:setPinned', ids, pinned) as Promise<import('./api-contract').PinChange>,
    attributionStats: () =>
      ipcRenderer.invoke('events:attributionStats') as Promise<{ attempted: number; resolved: number }>
  },
  delivery: {
    answer: (input: { planId: string; key: string; decision: 'deliver' | 'withhold'; always?: 'project' | 'machine' }) =>
      ipcRenderer.invoke('delivery:answer', input) as Promise<{ ok: true; marks: number } | { ok: false; error: string }>,
    activitySelection: (projectId: string, ids: string[]) =>
      ipcRenderer.invoke('delivery:activitySelection', projectId, ids) as Promise<import('../core/activity-contract').ActivityDeliverySelection | null>,
    changeActivitySelection: (projectId: string, ids: string[], action: import('../core/activity-contract').ActivityDeliveryAction, endAt?: number) =>
      ipcRenderer.invoke('delivery:changeActivitySelection', projectId, ids, action, endAt) as Promise<boolean>,
    listRules: () => ipcRenderer.invoke('delivery:listRules') as Promise<ReturnType<typeof import('../core/delivery/rule-changes').deliveryRuleList> | null>,
    removeRule: (id: string, scope: 'project' | 'machine') => ipcRenderer.invoke('delivery:removeRule', id, scope) as Promise<boolean>,
    setExcluded: (eventId: string, excluded: boolean) =>
      ipcRenderer.invoke('delivery:setExcluded', eventId, excluded) as Promise<boolean | null>,
    exclusionStatus: (eventId: string) =>
      ipcRenderer.invoke('delivery:isExcluded', eventId, true) as Promise<{ excluded: boolean; ruleLocked: boolean }>
  },
  httpBody: {
    read: (ref: { sha256: string; size: number; file: string; encoding: 'text' | 'base64' }) =>
      ipcRenderer.invoke('httpBody:read', ref) as Promise<string | null>
  },
  marker: {
    create: (data: { title: string; notes?: string; category?: 'cleanup'; atTimestamp?: number; url?: string; causes?: string[]; contentAnchor?: import('../core/content-contract').ContentAnchor }) => ipcRenderer.invoke('marker:create', data),
    amend: (markerId: string, changes: { title?: string; notes?: string }) =>
      ipcRenderer.invoke('marker:amend', markerId, changes),
    amendments: (ids: string[]) => ipcRenderer.invoke('marker:amendments', ids) as Promise<RedLogEvent[]>,
    onShortcut: (cb: (info: { heldFrame?: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, info?: { heldFrame?: string }): void => cb(info ?? {})
      ipcRenderer.on('shortcut:marker', handler)
      return () => ipcRenderer.removeListener('shortcut:marker', handler)
    }
  },
  screenshot: {
    capture: (causeEventId?: string, opts?: { heldFrame?: string; hideOwnWindows?: boolean }) =>
      ipcRenderer.invoke('screenshot:capture', causeEventId, opts),
    onShortcutResult: (cb: (r: { ok: boolean }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, r: { ok: boolean }): void => cb(r)
      ipcRenderer.on('screenshot:shortcutResult', handler)
      return () => ipcRenderer.removeListener('screenshot:shortcutResult', handler)
    },
    deleteFile: (eventId: string, filePath: string) => ipcRenderer.invoke('screenshot:deleteFile', eventId, filePath),
    /** A2: store the system clipboard's image as a screenshot of this project. */
    paste: () => ipcRenderer.invoke('screenshot:paste') as Promise<import('../main/services/screenshot-agent').PasteResult>,
    discardPaste: (token: string) => ipcRenderer.invoke('screenshot:discardPaste', token) as Promise<import('../main/services/screenshot-agent').DiscardPasteResult>
    // v0.6.98 B: `read` IPC dropped. v0.6.97 B moved every renderer call site
    // onto the `redlog-screenshot://` custom protocol (streamed direct from
    // disk, no base64 round-trip). Nothing in-tree references screenshot.read
    // any more, and keeping the IPC alive means any future path-traversal
    // regression in the handler is still exploitable via a compromised
    // renderer. The main-process handler is dropped in the same commit.
  },
  scope: {
    policy: () => ipcRenderer.invoke('scope:policy'),
    getObservations: () => ipcRenderer.invoke('scope:getObservations'),
    getObservationCount: () => ipcRenderer.invoke('scope:getObservationCount'),
    isConfigured: () => ipcRenderer.invoke('scope:isConfigured'),
    addTarget: (target: string, opts?: { expectProjectId?: string }) => ipcRenderer.invoke('scope:addTarget', target, opts) as Promise<boolean | import('../core/ipc-outcome').ProjectChanged | { ok: false; error: 'project-archived' }>,
    fileInForce: () => ipcRenderer.invoke('scope:fileInForce'),
    getLastRecompute: () => ipcRenderer.invoke('scope:getLastRecompute')
  },
  chain: {
    length: () => ipcRenderer.invoke('chain:length'),
    anchors: () => ipcRenderer.invoke('chain:anchors'),
    anchorNow: () => ipcRenderer.invoke('chain:anchorNow'),
    verify: () => ipcRenderer.invoke('chain:verify'),
    onVerifyProgress: (cb: (p: { walked: number; total: number }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, p: { walked: number; total: number }): void => cb(p)
      ipcRenderer.on('chain:verifyProgress', handler)
      return () => ipcRenderer.removeListener('chain:verifyProgress', handler)
    },
    upgrade: (id?: string) => ipcRenderer.invoke('chain:upgrade', id)
  },
  loot: {
    getCount: () => ipcRenderer.invoke('loot:getCount'),
    countIsPartial: () => ipcRenderer.invoke('loot:countIsPartial'),
    rules: () => ipcRenderer.invoke('loot:rules')
  },
  cdp: {
    getTab: () => ipcRenderer.invoke('cdp:getTab'),
    setPort: (port: number) => ipcRenderer.invoke('cdp:setPort', port)
  },
  browser: {
    detect: () => ipcRenderer.invoke('browser:detect'),
    list: () => ipcRenderer.invoke('browser:list'),
    status: () => ipcRenderer.invoke('browser:status'),
    launch: () => ipcRenderer.invoke('browser:launch'),
    stop: () => ipcRenderer.invoke('browser:stop'),
    /** Fires whoever ended it, including the operator closing the window. */
    onExited: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on('browser:exited', handler)
      return () => ipcRenderer.removeListener('browser:exited', handler)
    }
  },
  httpCapture: {
    status: () => ipcRenderer.invoke('httpCapture:status'),
    start: () => ipcRenderer.invoke('httpCapture:start'),
    stop: () => ipcRenderer.invoke('httpCapture:stop'),
    verifyInBrowser: (nonce: string) => ipcRenderer.invoke('httpCapture:verifyInBrowser', nonce),
    checkChain: (nonce: string, listener: string) => ipcRenderer.invoke('httpCapture:checkChain', nonce, listener),
    onVerify: (cb: (report: import('../core/http-verify').HttpVerifyReport) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, report: import('../core/http-verify').HttpVerifyReport) => cb(report)
      ipcRenderer.on('httpCapture:verify', handler)
      return () => ipcRenderer.removeListener('httpCapture:verify', handler)
    }
  },
  data: {
    resolveExportPlan: (request: ExportRequest, options?: { splitGroups?: string[] }) => ipcRenderer.invoke('data:resolveExportPlan', request, options),
    executeExportPlan: (input: { planId: string; destDir?: string }) => ipcRenderer.invoke('data:executeExportPlan', input),
    rawTranscriptPreview: (planId: string) => ipcRenderer.invoke('data:rawTranscriptPreview', planId),
    approveRawTranscripts: (input: { planId: string; files: Array<{ path: string; sha256: string }>; locale: 'en' | 'zh-TW' }) => ipcRenderer.invoke('data:approveRawTranscripts', input),
    withdrawRawTranscripts: (planId: string) => ipcRenderer.invoke('data:withdrawRawTranscripts', planId) as Promise<boolean>,
    recentExport: () => ipcRenderer.invoke('data:recentExport'),
    exportDestination: () => ipcRenderer.invoke('data:exportDestination') as Promise<string | null>,
    pickExportDir: () => ipcRenderer.invoke('data:pickExportDir') as Promise<string | null>,
    revealExport: (target: string) => ipcRenderer.invoke('data:revealExport', target) as Promise<boolean>
  },
  bundleView: {
    pickAndImport: () => ipcRenderer.invoke('bundleView:pickAndImport'),
    cancel: () => ipcRenderer.invoke('bundleView:cancel'),
    open: (id: string) => ipcRenderer.invoke('bundleView:open', id),
    close: () => ipcRenderer.invoke('bundleView:close'),
    info: () => ipcRenderer.invoke('bundleView:info'),
    withheld: () => ipcRenderer.invoke('bundleView:withheld'),
    inexact: (ids: string[]) => ipcRenderer.invoke('bundleView:inexact', ids),
    onProgress: (cb: (progress: { stage: import('../core/bundle-import/import').ImportProgress }) => void) => {
      const handler = (_e: unknown, progress: { stage: import('../core/bundle-import/import').ImportProgress }): void => cb(progress)
      ipcRenderer.on('bundleView:progress', handler)
      return () => ipcRenderer.removeListener('bundleView:progress', handler)
    }
  },
  hooks: {
    detect: () => ipcRenderer.invoke('hooks:detect'),
    terminalPolicy: () => ipcRenderer.invoke('hooks:terminalPolicy'),
    setTerminalApp: (value: string) => ipcRenderer.invoke('hooks:setTerminalApp', value),
    install: (hookId: string) => ipcRenderer.invoke('hooks:install', hookId),
    installPreview: (hookId: string) => ipcRenderer.invoke('hooks:installPreview', hookId),
    uninstall: (hookId: string) => ipcRenderer.invoke('hooks:uninstall', hookId),
    footprint: () => ipcRenderer.invoke('local:footprint'),
    restoreFootprint: () => ipcRenderer.invoke('local:restore'),
    installSystemCa: (sha1: string) => ipcRenderer.invoke('local:caInstall', sha1),
    removeSystemCa: (sha1: string) => ipcRenderer.invoke('local:caRemove', sha1),
    exportCa: () => ipcRenderer.invoke('local:caExport'),
    removeRetiredLines: (hookId: string) => ipcRenderer.invoke('hooks:removeRetiredLines', hookId)
  },
  tools: {
    detection: () => ipcRenderer.invoke('tools:detection'),
    rescan: (reason: 'settings-open' | 'manual') => ipcRenderer.invoke('tools:rescan', reason)
  },
  runtime: {
    preflight: () => ipcRenderer.invoke('runtime:preflight'),
    install: (id: string) => ipcRenderer.invoke('runtime:install', id),
    cancelInstall: (id: string) => ipcRenderer.invoke('runtime:cancelInstall', id)
  },
  plugins: {
    officialAgents: () => ipcRenderer.invoke('plugins:officialAgents') as Promise<import('../core/plugins/official-agents').OfficialAgentPlugin[]>,
    installOfficialAgent: (agentKind: string) => ipcRenderer.invoke('plugins:installOfficialAgent', agentKind) as Promise<import('../core/plugins/official-agents').OfficialAgentMutation>,
    uninstallOfficialAgent: (agentKind: string) => ipcRenderer.invoke('plugins:uninstallOfficialAgent', agentKind) as Promise<import('../core/plugins/official-agents').OfficialAgentMutation>,
    list: () => ipcRenderer.invoke('plugins:list'),
    eventTypes: () => ipcRenderer.invoke('plugins:eventTypes'),
    reload: () => ipcRenderer.invoke('plugins:reload'),
    testSample: (text: string) => ipcRenderer.invoke('plugins:testSample', text),
    openFolder: () => ipcRenderer.invoke('plugins:openFolder'),
    setEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke('plugins:setEnabled', id, enabled),
    grant: (id: string) => ipcRenderer.invoke('plugins:grant', id),
    revoke: (id: string) => ipcRenderer.invoke('plugins:revoke', id)
  },
  storage: {
    breakdown: () => ipcRenderer.invoke('storage:breakdown') as Promise<import('../core/retention').StorageBreakdown | null>,
    cleanLarge: (upTo: number) => ipcRenderer.invoke('storage:cleanLarge', upTo) as Promise<{ removed: number; freedBytes: number; failed: number }>
  },
  capture: {
    health: () => ipcRenderer.invoke('capture:health'),
    clearUnattributedSpool: (upTo: number) => ipcRenderer.invoke('capture:clearUnattributedSpool', upTo),
    openPrerequisiteFix: (url: string) => ipcRenderer.invoke('capture:openPrerequisiteFix', url)
  },
  operators: {
    list: () => ipcRenderer.invoke('operators:list')
  },
  visibility: {
    signals: () => ipcRenderer.invoke('visibility:signals')
  },
  recording: {
    get: (): Promise<boolean> => ipcRenderer.invoke('recording:get'),
    toggle: (): Promise<boolean> => ipcRenderer.invoke('recording:toggle'),
    onChange: (cb: (recording: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, r: boolean) => cb(r)
      ipcRenderer.on('recording:changed', handler)
      return () => ipcRenderer.removeListener('recording:changed', handler)
    }
  },
  pivots: {
    getActive: (): Promise<Array<{ via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }>> =>
      ipcRenderer.invoke('pivots:getActive'),
    onChange: (cb: (pivots: Array<{ via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }>) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, p: Array<{ via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }>) => cb(p)
      ipcRenderer.on('pivots:changed', handler)
      return () => ipcRenderer.removeListener('pivots:changed', handler)
    }
  },
  terminal: {
    spawn: (id: string, cols: number, rows: number, shellId?: string) =>
      ipcRenderer.invoke('terminal:spawn', id, cols, rows, shellId),
    shells: () => ipcRenderer.invoke('terminal:shells'),
    write: (id: string, data: string) => ipcRenderer.send('terminal:write', id, data),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.send('terminal:resize', id, cols, rows),
    ack: (id: string, chars: number) => ipcRenderer.send('terminal:ack', id, chars),
    kill: (id: string) => ipcRenderer.send('terminal:kill', id),
    list: () => ipcRenderer.invoke('terminal:list'),
    onData: (id: string, cb: (data: string) => void) => {
      const channel = `terminal:data:${id}`
      const handler = (_e: Electron.IpcRendererEvent, data: string) => cb(data)
      ipcRenderer.on(channel, handler)
      return () => ipcRenderer.removeListener(channel, handler)
    },
    onExit: (id: string, cb: (exitCode: number) => void) => {
      const channel = `terminal:exit:${id}`
      const handler = (_e: Electron.IpcRendererEvent, code: number) => cb(code)
      ipcRenderer.on(channel, handler)
      return () => ipcRenderer.removeListener(channel, handler)
    },
    onCastState: (id: string, cb: (state: TerminalCastState) => void) => {
      const channel = `terminal:castState:${id}`
      const handler = (_e: Electron.IpcRendererEvent, state: TerminalCastState) => cb(state)
      ipcRenderer.on(channel, handler)
      return () => ipcRenderer.removeListener(channel, handler)
    },
    replay: (eventId: string) => ipcRenderer.invoke('terminal:replay', eventId),
    replaySession: (eventId: string) => ipcRenderer.invoke('terminal:replaySession', eventId),
    replayAtTime: (atMs: number) => ipcRenderer.invoke('terminal:replayAtTime', atMs)
  },
  wsl: {
    listDistros: () => ipcRenderer.invoke('wsl:listDistros'),
    getNetworkMode: () => ipcRenderer.invoke('wsl:getNetworkMode'),
    installHook: (distro: string, shell: string) => ipcRenderer.invoke('wsl:installHook', distro, shell),
    installPreview: (distro: string, shell: string) => ipcRenderer.invoke('wsl:installPreview', distro, shell),
    uninstallHook: (distro: string, shell: string) => ipcRenderer.invoke('wsl:uninstallHook', distro, shell),
    runDiagnostics: (distro: string) => ipcRenderer.invoke('wsl:runDiagnostics', distro)
  },
  overlay: {
    toggle: () => ipcRenderer.send('overlay:toggle'),
    hide: () => ipcRenderer.send('overlay:hide'),
    isVisible: () => ipcRenderer.invoke('overlay:isVisible'),
    onVisibilityChanged: (cb: (visible: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, visible: boolean): void => cb(visible)
      ipcRenderer.on('overlay:visibilityChanged', handler)
      return () => ipcRenderer.removeListener('overlay:visibilityChanged', handler)
    },
    moveToCorner: (corner: 'tl' | 'tr' | 'bl' | 'br') => ipcRenderer.send('overlay:moveToCorner', corner),
    setPassThrough: (on: boolean) => ipcRenderer.send('overlay:setPassThrough', on)
  },
  // The HUD's settings: the operator's, the same in every project.
  hudPrefs: {
    get: () => ipcRenderer.invoke('hudPrefs:get'),
    set: (partial: Partial<HudPrefs>) => ipcRenderer.invoke('hudPrefs:set', partial),
    onChanged: (cb: (prefs: HudPrefs) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, prefs: HudPrefs): void => cb(prefs)
      ipcRenderer.on('hudPrefs:changed', handler)
      return () => ipcRenderer.removeListener('hudPrefs:changed', handler)
    }
  }
}

contextBridge.exposeInMainWorld('redlog', api)
