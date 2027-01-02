// The renderer bridge contract: what `window.redlog` offers (#132).
//
// One module, imported by all three sides. `src/preload/index.ts` builds the
// bridge as `const api: RedLogAPI`, so tsc checks the object against this
// contract both ways: a method missing from either side, or a signature the
// two disagree on, is a type error. The renderer's `Window.redlog` is this
// type (`src/renderer/src/env.d.ts`), and main and the renderer import the
// shared shapes from here by name.
//
// It used to be the body of `env.d.ts`, a global script: every shape in it was
// an ambient name any file could use without an import, which made it
// impossible to tell from a file what it depended on, and let main pick up
// renderer types by accident.

/** Spec 073 FR-039a: the parts of a recovery report the picker shows
 *  (src/core/project-recover.ts RecoveryReport has them all). */
export interface RecoverySummaryReport {
  tables: Array<{ name: string; kept: number; unreadable: Array<{ from: number; to: number | null }>; endUnknown?: true; error?: string }>
  chain: { walked: number; breaks: Array<{ eventId: string; afterEventId: string | null; kind: 'missing-link' | 'hash-mismatch' }> }
  keyChanges: { kept: Array<{ eventId: string; operatorId: string; fingerprint: string | null }>; inCache: number | null; missing: number | null }
  files: { copied: number; unreadable: string[] }
}

export interface TerminalCastState {
  recording: boolean
  castTruncated: boolean
  paused: boolean
  recordingReason?: 'no-project' | 'recording-failed'
  recordingError?: string
}

/** core/hooks-manager LocalFootprint (#175). */
export type LocalFootprint = import('../core/hooks-manager').LocalFootprint
export type CaInstallEntry = import('../main/services/system-ca-installer').CaInstallEntry
export type CaInstallResult = import('../main/services/system-ca-installer').CaInstallResult
/** The footprint with the system CA installs RedLog recorded (path B). */
export type HostFootprint = LocalFootprint & { systemCa: CaInstallEntry[]; systemCaStore: import('../main/services/system-ca-installer').CaStore | null }

export type ProjectScopeSummary = { state: 'set'; count: number } | { state: 'unset' } | { state: 'unknown' }

export interface ProjectMeta {
  id: string
  name: string
  createdAt: number
  lastOpened: number
  path: string
  dbSize?: number
  /** Spec 073 FR-031: set while the project is archived. */
  archivedAt?: number
}

export interface ExportSnapshot {
  chainedMaxRowId: number
  loggedMaxRowId: number
  takenAt: number
}

export type ExportFormat = 'json' | 'ndjson' | 'bundle' | 'har' | 'timeline' | 'markdown'
export interface ManualStep {
  /** RedLog's own steps: translated as `settings.hookStep.<id>`. */
  id?: string
  label: string
  command?: string
}

export interface HookInfo {
  platforms?: Array<'darwin' | 'linux' | 'win32'>
  id: string
  name: string
  description: string
  agentType: string
  installed: boolean
  available: boolean
  /** Listed dependencies not found on PATH, by name from the manifest. */
  missing?: string[]
  /** Set when a plugin capture's commands are withheld, and why. */
  stepsWithheld?: 'needs-consent' | 'hash-changed' | 'bundled-changed'
  installMethod: 'claude-settings' | 'shell-source' | 'powershell-profile' | 'manual'
  hookFile: string
  manualSteps?: ManualStep[]
  /** How to undo it. Computed in core for every hook and, until now, rendered
   *  by nothing — including the mitmproxy CA removal, which is the longest
   *  lived thing RedLog can leave on a machine. */
  removalSteps?: ManualStep[]
  /** Where this shell's rc files load a hook file RedLog no longer ships. */
  retiredLines?: Array<{ file: string; line: number }>
  /** Shipped with RedLog, rather than contributed by an installed plugin. */
  builtin?: boolean
  /** Contributed by a plugin that has been switched off. Still listed: these
   *  producers run outside RedLog, so switching them off here does not stop
   *  them, and a row that disappears reads as one that is not happening. */
  disabled?: boolean
  /** The steps are an extra, not a setup RedLog needs the operator to do. */
  stepsAreOptional?: boolean
}

export type ExportSubset = import('../core/export-plan').ExportSubset
export type ExportRequest = import('../core/export-plan').ExportRequest
export type ExportAttachmentRow = import('../core/export-attachments').ExportAttachment
export type HudPrefs = import('../core/hud-prefs').HudPrefs
/** One picked file's outcome from `artifacts:add` (core/artifacts.ts). */
export type ArtifactAddOutcome =
  | { ok: true; stored: string; sha256: string; bytes: number; originalPath: string; mtime: number; duplicate: boolean; eventId: string | null; relatedCommands: number }
  | { ok: false; error: 'not-a-file' | 'unreadable' | 'too-large' | 'no-space' | 'copy-failed' | 'empty'; originalPath: string; bytes?: number; detail?: string }
export interface ArtifactAddResponse { canceled: boolean; results: ArtifactAddOutcome[] }
export type ExportPlanScopeFile = Pick<import('../core/export-plan').ExportPlan, 'scopeFile' | 'scopeFileState'>
export interface ResolvedExportPlan extends ExportPlanScopeFile {
  id: string
  fingerprint: string
  expiresAt: number
  snapshot: ExportSnapshot
  request: import('../core/export-plan').NormalizedExportRequest
  /** The boundary this plan was resolved against, so the menu can name it
   *  rather than guess at it. */
  scopeSnapshot: { targets: string[]; excludeTargets: string[]; personalDomains: string[] }
  capabilities: {
    snapshot: boolean
    boundedSubset: boolean
    piiScrubbing: boolean
    attachments: boolean
  }
  counts: {
    exchanges?: number
    examined: number
    included: number
    inScope: number
    outOfScope: number
    includedOutOfScope: number
    deliveredByDecision: number
    localInScope?: number
    automaticScreenshots?: number
    unanswered: number
    operatorExcluded: number
    cleared: number
    reclassified: number
    redacted: number
    attachmentsIncluded: number
    attachmentsMissing: number
    attachmentsUnattributed: number
    attachmentsExcludedByOperator: number
    unsupported: number
    truncatedOutputs?: number
    pauseWindows?: number
    captureGaps?: Array<{ reason: string; gaps: number; skippedUnits: number; unknownAmount: number }>
    interruptedRecordings?: number
    interruptedCommands?: number
    partialHttpFlows?: number
    partialHttpFlowsOutside?: number
  }
  attachments: ExportAttachmentRow[]
  redactionPreview?: import('../core/delivery/redaction-preview').FileRedactionPreview
  /** The rows nobody has answered for, in groups; no ids. */
  questions: Array<{ key: string; count: number; sessions: number; hint: string | null; rulePattern?: string; conflict?: { ruleLabel: string; scopeEntries: string[] } }>
}
export type ExportPlanResponse = { ok: true; plan: ResolvedExportPlan } | { ok: false; error: string }
/** Spec 080: one AI transcript session in an export's preview. `content` is
 *  the masked prefix, exactly the bytes the bundle would carry. */
export interface RawTranscriptPreviewSession {
  path: string
  sessionId: string | null
  agentKind: string | null
  status: 'available' | 'withheld-rows' | 'changed' | 'missing' | 'not-text'
  withheldRows: number
  sourceBytes: number
  bytes?: number
  sha256?: string
  lines?: number
  changedLines?: number
  replacements?: Record<string, number>
  content?: string
}
export type RawTranscriptPreview =
  | { ok: true; policyVersion: string; sessions: RawTranscriptPreviewSession[] }
  | { ok: false; error: string }
export type RawTranscriptApprovalResult =
  | { ok: true; approvalId: string; exportId: string; files: Array<{ path: string; sha256: string }> }
  | { ok: false; error: string }

export type ExportPlanResult = { ok: true; planId: string; fingerprint: string; artifactPath: string; counts: ResolvedExportPlan['counts']; warnings: string[]; delivery: import('../core/export-delivery').ExportDelivery } | { ok: false; error: string; check?: string; planId?: string; fingerprint?: string }



export interface IPStatus {
  offline?: boolean
  externalIP: string | null
  internalIP: string | null
  ipSafety: 'safe' | 'exposed' | 'unknown'
  lastCheck: number
  error: string | null
    link?: { type: 'wifi' | 'wired' | 'tunnel' | 'unknown'; name: string }
}

export interface RedLogEvent {
  id: string
  timestamp: number
  engagementId: string
  sessionId: string
  operatorId: string
  agentType: string
  hostname: string
  sourceIP: string | null
  targetId: string | null
  data: Record<string, unknown>
  hash?: string
  createdAt: number
  monotonicNs?: string | null
  ntpOffsetMs?: number | null
  tier: 'chained' | 'logged'
  rowId?: number
}

export interface BrowserTabInfo {
  timedOut?: boolean
  url: string | null
  title: string | null
  connected: boolean
  /** Port the connector is polling — quote this in setup guidance. */
  port: number
}

export interface WslDistro {
  name: string
  state: 'Running' | 'Stopped' | 'Installing' | 'Converting'
  version: number
  isDefault: boolean
  shells: string[]
  hookStatus: {
    bash: 'installed' | 'not-installed' | 'no-shell'
    zsh: 'installed' | 'not-installed' | 'no-shell'
  }
}

export interface WslDiagnosticResult {
  distro: string
  checks: Array<{ name: string; status: 'pass' | 'fail' | 'warn'; message: string }>
}

export interface RedLogAPI {
  platform: string
  app: {
    checkForUpdates: () => Promise<void>
    /** The check nobody pressed: asked at launch and at the project picker. */
    autoCheckForUpdates: () => Promise<void>
    updateStatus: () => Promise<import('../main/services/update-status').UpdateStatus>
    /** Where the command-line client is installed; null when this build has none. */
    cliPath: () => Promise<string | null>
    cancelUpdate: () => Promise<boolean>
    installUpdate: () => Promise<void>
    takeUpdateOutcome: () => Promise<import('../main/services/update-marker').UpdateOutcome | null>
    onUpdateOutcomeReady: (cb: () => void) => () => void
    onUpdateStatus: (cb: (status: import('../main/services/update-status').UpdateStatus) => void) => () => void
    openExternal: (url: string) => Promise<{ ok: true } | { ok: false; error: string }>
    setQuitText: (text: Record<string, string>) => void
    setTrayText: (text: Record<string, string>) => void
    quit: () => void
  }
  debug: {
    status: () => Promise<{ enabled: boolean; path: string }>
    set: (on: boolean) => Promise<{ enabled: boolean; path: string }>
    reveal: () => Promise<void>
  }
  /** C3.2: the local API's port (Settings → About, "Local API and CLI"). */
  localApi: {
    status: () => Promise<import('../core/api-prefs').LocalApiStatus>
    setPort: (port: number) => Promise<import('../core/api-prefs').LocalApiMove>
    rotateToken: () => Promise<import('../core/api-server').TokenRotation>
  }
  ui: {
    contextMenu: (
      items: import('../main/context-menu').RendererMenuItem[]
    ) => Promise<string | null>
  }
  clipboard: {
    writeText: (text: string) => Promise<boolean>
    readText: () => Promise<string>
  }
  project: {
    list: () => Promise<ProjectMeta[]>
    /** Read-only scope answer per project id; a scope that could not be read is `unknown`, not `unset`. */
    scopeSummaries: () => Promise<Record<string, ProjectScopeSummary>>
    /** #175: what a new project may take from the one opened last. */
    inheritableScope: () => Promise<{ projectName: string; excludeTargets: string[]; personalDomains: string[] } | null>
    /** The directory new projects are created in. */
    root: () => Promise<string>
    availableBytes: () => Promise<number | null>
    canRestoreIndex: () => Promise<boolean>
    restoreIndex: () => Promise<boolean>
    create: (name: string, initialConfig?: Partial<RedLogConfigPartial>) => Promise<ProjectMeta>
    /** `cancelled`: Cancel, or another open, ended the database check
     *  (Spec 073 FR-039a); the project was not opened. `repaired`: the cancel
     *  came after an index rebuild had begun, which finished and is logged. */
    open: (id: string) => Promise<(ProjectMeta & { readOnly?: boolean }) | { cancelled: true; repaired: boolean } | null>
    /** Ends the database check an open is waiting for. False when none is. */
    cancelOpen: () => Promise<boolean>
    /** The check an open waits for: which phase, and how large the database is. */
    onOpenCheck: (cb: (progress: { id: string; phase: 'checking' | 'repairing'; bytes: number }) => void) => () => void
    delete: (id: string) => Promise<boolean>
    /** `readOnly` is the session of an archived project (Spec 073 FR-032). */
    active: () => Promise<{ id: string; name: string; createdAt: number; readOnly?: boolean } | null>
    close: () => Promise<boolean>
    rename: (id: string, name: string) => Promise<{ ok: boolean; name?: string; error?: string }>
    /** Spec 073 FR-031: only a project that is not open; null is the refusal. */
    archive: (id: string) => Promise<ProjectMeta | null>
    unarchive: (id: string) => Promise<ProjectMeta | null>
    /** Spec 073 FR-038: asks for a folder, then writes the backup into it. */
    backup: (id: string) => Promise<{ ok: true; path: string; files: number; bytes: number } | { ok: false; reason: string; detail?: string }>
    /** Spec 073 FR-039a: asks for a folder, then copies what can be read of the
     *  project into it, with a report (src/core/project-recover.ts). */
    recover: (id: string) => Promise<{ ok: true; path: string; report: RecoverySummaryReport } | { ok: false; reason: string; detail?: string }>
    /** Spec 073 FR-039: asks for a backup folder, then restores it as a new project. */
    restore: () => Promise<{ ok: true; project: { id: string; name: string; createdAt: number }; path: string; files: number; bytes: number; signingKey: { kind: 'unchanged' } | { kind: 'added'; operatorId: string; publicKey: string; fingerprint: string; previousFingerprint: string | null; endorsed: false; created: boolean } } | { ok: false; reason: string; detail?: string }>
  }
  ip: {
    getStatus: () => Promise<IPStatus>
    onStatus: (cb: (status: IPStatus) => void) => () => void
  }
  config: {
    get: () => Promise<unknown>
    /** Whole-object save, kept for the e2e fixtures. Pages send `patch`. */
    save: (config: unknown, opts?: { expectProjectId?: string }) => Promise<boolean>
    /** The fields a page changed, each with the value it last saw there. */
    patch: (patch: import('../core/config-patch').ConfigPatch) => Promise<import('../core/config-patch').ConfigSaveResult>
    exportProfile: () => Promise<string | null>
    importProfile: (opts?: { scopeOnly?: boolean }) => Promise<import('../core/profile-import').ProfileImportResult>
  }
  operator: {
    /** This machine's signing key for the open project's operator id: its
     *  SHA-256 fingerprint, or null when the machine holds no key for it.
     *  `operatorId` is null when no project is open. Never creates a key. */
    signingKey: () => Promise<{ operatorId: string | null; fingerprint: string | null }>
  }
  /** The operator's mask words (`redaction.denylist`). */
  redaction: {
    /** A dry run of `words` on `text`: how the capture view and an export
     *  would mask it. Nothing is stored. */
    testWords: (text: string, words: string[]) => Promise<import('../core/mask-words').MaskWordsTestResult>
    /** The operator's own patterns live capture stopped this session for
     *  running out of time; they no longer mask in the capture view. */
    stopped: () => Promise<{ denylist: string[]; allowlist: string[] }>
  }
  targetContext: {
    get: () => Promise<string | null>
    set: (target: string | null) => Promise<{ ok: boolean; target: string | null; error?: 'project-archived' }>
    onChange: (cb: (target: string | null) => void) => () => void
  }
  /** #221: copy operator-picked local files into the project as evidence. */
  artifacts: {
    /** `title`: the picker's title, already translated */
    add: (title?: string) => Promise<ArtifactAddResponse | null>
    /** Files dropped on the window; the main process asks before adding. */
    addDropped: (files: File[], text: { title: string; message: string; confirm: string; cancel: string }) => Promise<ArtifactAddResponse | null>
    /** Show an evidence file in the file manager (never opens it). */
    reveal: (kind: 'artifact' | 'screenshot', file: string) => Promise<boolean>
  }
  agents: {
    sessions: () => Promise<Array<{ agentKind: string; sessionId: string; cwd?: string; recording: boolean }>>,
    /** The AI tools whose local session files RedLog can read, and whether each folder exists here. */
    sources: (roots?: Record<string, string>) => Promise<Array<{ id: string; label: string; root: string; detected: boolean }>>
    /** #15: whether Claude Code's settings hold the cause bridge's hooks. */
    causeBridge: () => Promise<import('../core/agent-cause-bridge').CauseBridgeStatus>
    /** Add or remove them; machine-wide, not per project. */
    setCauseBridge: (on: boolean) => Promise<import('../core/agent-cause-bridge').CauseBridgeStatus>
  }
  /** C2.1: what this machine has that RedLog can record. Read-only; runs only
   *  when asked. A result says "detected" or "set up", never "verified". */
  environment: {
    scan: () => Promise<import('../core/environment-scan').EnvironmentScan>
  }
  hookConfig: {
    get: () => Promise<{ excludedPaths: string[] }>
    save: (cfg: { excludedPaths?: string[] }) => Promise<boolean>
    /** `title`: the picker's title, already translated */
    pickPath: (title?: string) => Promise<string | null>
  }
  content: {
    copySaved: (ref: import('../core/content-contract').ContentRef) => Promise<import('../core/content-contract').ContentResult<{bytes:number}>>
    save: (ref: import('../core/content-contract').ContentRef) => Promise<import('../core/content-contract').ContentResult<{path:string;bytes:number}|null>>
    anchor: (req: import('../core/content-contract').ContentAnchorRequest) => Promise<import('../core/content-contract').ContentResult<import('../core/content-contract').ContentAnchor>>
    resolveAnchor: (req: import('../core/content-contract').ContentAnchor) => Promise<import('../core/content-contract').ContentResult<{ text: string; offset: number }>>

    list: (req: { projectId: string; eventId: string }) => Promise<import('../core/content-contract').ContentResult<import('../core/content-contract').ContentDescriptor[]>>
    read: (req: import('../core/content-contract').ContentReadRequest) => Promise<import('../core/content-contract').ContentResult<import('../core/content-contract').ContentWindow>>
    find: (req: import('../core/content-contract').ContentFindRequest) => Promise<import('../core/content-contract').ContentResult<import('../core/content-contract').ContentFindResult>>
    /** #176: fact preview of an attached Nmap, ffuf or nuclei file; null when it is none of those. */
    scanPreview: (req: { projectId: string; eventId: string }) => Promise<import('../core/content-contract').ContentResult<import('../core/scan-preview').ScanArtifactPreview | null>>
  }
  events: {
    commandEvidence: () => Promise<{ builtin: boolean; external: boolean }>
    query: (opts: import('../core/db/events').EventQueryOptions) => Promise<RedLogEvent[]>
    queryPage: (opts: import('../core/db/events').EventFilter & { limit?: number; cursor?: string | null; excludeHousekeeping?: boolean }) => Promise<{
      items: RedLogEvent[]
      hasMore: boolean
      nextCursor: string | null
    }>
    queryHttpFlowPage: (opts: import('../core/db/events').HttpFlowQueryOptions) => Promise<import('../core/db/events').HttpFlowPage>
    /** v0.13.0: optional tier. Omitted (or 'chained') = the chained/audit
     *  count — every existing caller means this. 'logged' returns the
     *  supporting-evidence count. 'all' returns both summed. */
    getCount: (tier: import('../core/db/events').EventTierFilter) => Promise<number>
    runQuery: (
      req: import('../core/db/events').EventQueryRequest
    ) => Promise<import('../core/db/events').EventQueryResult | import('../core/ipc-outcome').ProjectChanged>
    sourceSessions: (req: import('../core/source-sessions').SourceSessionRequest) => Promise<import('../core/source-sessions').SourceSessionPage | import('../core/ipc-outcome').ProjectChanged>
    activityPage: (req: import('../core/activity-contract').ActivityRequest) => Promise<import('../core/activity-contract').ActivityPage | import('../core/ipc-outcome').ProjectChanged>
    excludeActivityMatches: (req: import('../core/activity-contract').ActivityRequest, matchKey: string) => Promise<boolean | import('../core/ipc-outcome').ProjectChanged>
    activityMembers: (req: import('../core/activity-contract').ActivityMembersRequest) => Promise<import('../core/activity-contract').ActivityMembersPage | import('../core/ipc-outcome').ProjectChanged>
    /** Spec 038: how many rows a page or a query walks past `cursor`. */
    count: (req: import('../core/db/events').EventCountRequest) => Promise<number>
    span: (req: import('../core/db/events').EventCountRequest) => Promise<{ first: number; last: number } | null>
    /** Spec 038: which of up to 1000 held ids the filter (and query) admit. */
    matchIds: (req: import('../core/db/events').EventMatchRequest) => Promise<string[]>
    toolCounterparts: (
      keys: import('../core/db/events').ToolPairKey[]
    ) => Promise<RedLogEvent[]>
    /** #15: captured shell and HTTP rows that name these tool calls. */
    toolCauseEvidence: (
      keys: import('../core/db/events').ToolCauseKey[]
    ) => Promise<import('../core/db/events').ToolCauseEvidence[]>
    /** #15: the host each of up to 2000 AI tool-call rows aims at. */
    toolTargets: (eventIds: string[]) => Promise<Array<{ eventId: string; target: string }>>
    distinctAgentTypes: () => Promise<string[]>
    /** §9/§14-4c: per-target counts + first/last-seen, aggregated in SQL over
     *  the whole timeline (both tiers) — replaces a capped client-side rollup. */
    aggregateTargets: () => Promise<import('../core/db/events').TargetAggregate[]>
    queryBackgroundHosts: () => Promise<import('../core/http-browser-own').BackgroundHostsReply>
    queryScreenshotPage: (opts: { limit?: number; cursor?: string | null; trigger?: string | null; targetId?: string | null }) => Promise<{
      items: RedLogEvent[]
      hasMore: boolean
      deletedIds?: string[]
      nextCursor: string | null
    }>
    /** §10: distinct hosts across the timeline for ⌘K host search. */
    distinctHosts: () => Promise<import('../core/db/events').HostAggregate[]>
    /** Full-text search inside terminal recordings — see src/core/cast-index.ts. */
    searchCasts: (query: string, limit?: number) => Promise<Array<{
      castRel: string; tMs: number; off: number; len: number; snippet: string; version?:string
    }>>
    castIndexStatus: () => Promise<import('../core/cast-index').BackfillStatus>
    bodyIndexStatus: () => Promise<{ rows: number; total: number }>
    readCastRange: (castRel: string, off: number, len: number, version?:string) => Promise<{
      text: string; bytes: number; truncated: boolean
    } | null>
    queryByFlowId: (flowId: string) => Promise<RedLogEvent[]>
    /** What a streamed flow's saved rows prove about its end; null for an ordinary flow (#291). */
    streamCompletion: (flowId: string) => Promise<import('../core/stream-completion').StreamCompletion | null>
    commandOutput: (commandId: string) => Promise<import('../core/db/events').CommandOutputPage>
    commandEnds: (commandIds: string[]) => Promise<RedLogEvent[]>
    getById: (ids: string[]) => Promise<RedLogEvent[]>
    /** Which of these rows are cleanup to-dos (UI v2 §13.7), at most 500. The main process decides from the stored rows. */
    cleanupTodoIds: (ids: string[]) => Promise<string[]>
    causalChain: (anchorId: string, opts?: { maxDepth?: number; eventLimit?: number }) => Promise<import('../core/db/events').EventCausalChain>
    onNewBatch: (cb: (events: RedLogEvent[]) => void) => () => void
    setNote: (eventId: string, note: string) => Promise<EventNote | null>
    getNote: (eventId: string) => Promise<EventNote | null>
    annotatedIds: () => Promise<string[]>
    /** The evidence basket: pinned ids, local and off the chain (UI v2 spec section 13.1). */
    pins: () => Promise<PinsState>
    /** Refused with `project-read-only` in an archived project or a bundle's view. */
    setPinned: (ids: string[], pinned: boolean) => Promise<PinChange>
    attributionStats: () => Promise<{ attempted: number; resolved: number }>
  }
  delivery: {
    /** Answers one question group of a resolved plan with a delivery mark. The
     *  plan is stale afterwards: resolve a new one. */
    answer: (input: { planId: string; key: string; decision: 'deliver' | 'withhold'; always?: 'project' | 'machine' }) =>
      Promise<{ ok: true; marks: number } | { ok: false; error: string }>
    /** Writes a delivery mark for the row: `true` withholds it, `false` clears.
     *  Resolves to the state the marks now give, or null when nothing was written. */
    activitySelection: (projectId: string, ids: string[]) => Promise<import('../core/activity-contract').ActivityDeliverySelection | null>
    changeActivitySelection: (projectId: string, ids: string[], action: import('../core/activity-contract').ActivityDeliveryAction, endAt?: number) => Promise<boolean>
    listRules: () => Promise<Array<{ id: string; action: 'deliver' | 'withhold'; scope: 'project' | 'machine'; match: { kind: 'host' | 'command' | 'path'; pattern: string } }> | null>
    removeRule: (id: string, scope: 'project' | 'machine') => Promise<boolean>
    setExcluded: (eventId: string, excluded: boolean) => Promise<boolean | null>
    exclusionStatus: (eventId: string) => Promise<{ excluded: boolean; ruleLocked: boolean; automatic?: boolean }>
  }
  httpBody: {
    read: (ref: { sha256: string; size: number; file: string; encoding: 'text' | 'base64' }) => Promise<string | null>
  }
  marker: {
    /** A new mark is a title and notes, with the time, address, cited step or evidence fragment it points at. It carries no severity and no category. */
    create: (data: { title: string; notes?: string; category?: 'cleanup'; atTimestamp?: number; url?: string; causes?: string[]; contentAnchor?: import('../core/content-contract').ContentAnchor }) => Promise<RedLogEvent>
    /** Append a correction. Never mutates the marker — see core/marker-amend.ts. */
    amend: (markerId: string, changes: { title?: string; notes?: string }) =>
      Promise<{ ok: true; event: RedLogEvent } | { ok: false; error: string; detail?: string }>
    amendments: (ids: string[]) => Promise<RedLogEvent[]>
    /** `heldFrame`: a screen frame taken when the shortcut fired, before
     *  RedLog came forward; pass it to `screenshot.capture` to use it. */
    onShortcut: (cb: (info: { heldFrame?: string }) => void) => () => void
  }
  screenshot: {
    /** `hideOwnWindows` takes RedLog off screen for the grab; `heldFrame`
     *  claims the frame held by the marker shortcut. */
    capture: (causeEventId?: string, opts?: { heldFrame?: string; hideOwnWindows?: boolean }) => Promise<string | null>
    /** The global screenshot chord fired; whether a frame was stored. */
    onShortcutResult: (cb: (r: { ok: boolean }) => void) => () => void
    deleteFile: (eventId: string, filePath: string) => Promise<{ ok: boolean; error?: string }>
    paste: () => Promise<import('../main/services/screenshot-agent').PasteResult>
    discardPaste: (token: string) => Promise<import('../main/services/screenshot-agent').DiscardPasteResult>
  }
  scope: {
    policy: () => Promise<{ targets: string[]; excludeTargets: string[] } | null>
    getObservations: () => Promise<{
      rows: Array<{
        id: string; target: string; command: string; timestamp: number
        sourceTs?: number; distance: string; judged: 'live' | 'retroactive'; cleared: boolean
      }>
      /** More violation records exist than the page read (Constitution IV). */
      truncated: boolean
    }>
    getObservationCount: () => Promise<number>
    isConfigured: () => Promise<boolean>
    /** Add one target to the scope of the project the caller meant. False: that
     *  project is no longer open, or the write failed. */
    addTarget: (target: string, opts?: { expectProjectId?: string }) => Promise<boolean | import('../core/ipc-outcome').ProjectChanged | { ok: false; error: 'project-archived' }>
    fileInForce: () => Promise<{ path: string } & import('../core/config').ScopeFileRead | null>
    /** The newest scope_recomputed summary, or null. The Scope banner is a
     *  projection of this row, which is why it needs no dismissal state. */
    getLastRecompute: () => Promise<Record<string, unknown> | null>
  }
  chain: {
    length: () => Promise<number>
    anchors: () => Promise<ChainAnchorInfo[]>
    anchorNow: () => Promise<ChainAnchorInfo | ChainSkipped | null>
    verify: () => Promise<{ ok: boolean; anchor: ChainAnchorInfo | null; currentHead: string | null; walked?: number; brokenAtEventId?: string | null; brokenReason?: string | null; clockAnomalies?: Array<{ eventId: string; reason: string }>; anchorMatchesWalkedHead?: boolean; signedCount?: number; unsignedCount?: number; noPubKeyCount?: number; authentication?: 'verified' | 'none' | 'failed'; authenticationReasons?: string[]; firstUncheckedEventId?: string | null }>
    upgrade: (id?: string) => Promise<ChainAnchorInfo | { upgraded: number; scanned: number } | ChainSkipped | null>
    /** How far the running walk has got: rows walked of the chained rows there were when it started. */
    onVerifyProgress: (cb: (p: { walked: number; total: number }) => void) => () => void
  }
  loot: {
    getCount: () => Promise<number>
    /** True when the count is a lower bound: a capped loot event stored only
     *  part of what it found (#695). */
    countIsPartial: () => Promise<boolean>
    /** Every loot rule, for the Settings switches (Spec 032). */
    rules: () => Promise<Array<{ id: string; type: string; confidence: 'high' | 'medium' | 'low'; pluginId: string | null; description?: string; stopped?: 'time_limit' }>>
  }
  cdp: {
    getTab: () => Promise<BrowserTabInfo>
    setPort: (port: number) => Promise<boolean>
  }
  browser: {
    detect: () => Promise<string | null>
    /** Every catalogued browser installed here (core/browser-catalog.ts). */
    list: () => Promise<import('../core/browser-catalog').DetectedBrowser[]>
    status: () => Promise<{ running: boolean }>
    launch: () => Promise<BrowserLaunchResult>
    stop: () => Promise<{ stopped: boolean }>
    onExited: (cb: () => void) => () => void
  }
  httpCapture: {
    status: () => Promise<ManagedProxyStatus>
    start: () => Promise<ManagedProxyStatus>
    /** `staleTerminals`: open built-in panes whose environment still names the proxy that just stopped. */
    stop: () => Promise<ManagedProxyStatus & { staleTerminals: number }>
    /** Load the #220 verification page for `nonce` in the capture browser. */
    verifyInBrowser: (nonce: string) => Promise<{ ok: boolean; error?: string }>
    /** #176: send one verification request through a Burp or Caido listener on this machine. */
    checkChain: (nonce: string, listener: string) => Promise<import('../core/upstream-chain').ChainCheckResult>
    /** Capture checks reported by the mitmproxy addon. */
    onVerify: (cb: (report: import('../core/http-verify').HttpVerifyReport) => void) => () => void
  }
  data: {
    resolveExportPlan: (request: ExportRequest, options?: { splitGroups?: string[] }) => Promise<ExportPlanResponse>
    /** `destDir`: a folder returned by `pickExportDir`; omitted means the project's exports folder. */
    executeExportPlan: (input: { planId: string; destDir?: string; singleFile?: boolean }) => Promise<ExportPlanResult>
    /** Spec 080: the AI transcript sessions a whole-project bundle plan could
     *  carry, each masked as the export would write it. */
    rawTranscriptPreview: (planId: string) => Promise<RawTranscriptPreview>
    /** Spec 080: ask main to confirm these sessions in its own dialog. The
     *  approval is written only if the operator presses the include button
     *  there; `canceled` when they do not. */
    approveRawTranscripts: (input: { planId: string; files: Array<{ path: string; sha256: string }>; locale: 'en' | 'zh-TW' }) => Promise<RawTranscriptApprovalResult>
    /** Forget the approval held for a plan; the export then carries none. */
    withdrawRawTranscripts: (planId: string) => Promise<boolean>
    /** The project's default exports folder, or null with no project open. */
    recentExport: () => Promise<{ ok: true; delivery: import('../core/export-delivery').ExportDelivery | null } | { ok: false; error: string }>
    exportDestination: () => Promise<string | null>
    /** System folder picker. Only a folder chosen here is accepted as a destination. */
    pickExportDir: () => Promise<string | null>
    /** Show a finished export in the file manager (inside the project, or a folder picked above). */
    revealExport: (target: string) => Promise<boolean>
  }
  /** C3.2(a): import someone else's bundle folder as a read-only view. */
  bundleView: {
    /** A folder dialog, then the import. `refused` names the rule that held;
     *  `import-failed` carries no detail. */
    pickAndImport: (source: 'folder' | 'file') => Promise<import('../main/ipc/bundle-view').BundleImportResult>
    /** Stop the running import; resolves once its folder is gone. */
    cancel: () => Promise<{ ok: boolean }>
    /** Open a finished import read-only: the live project closes first and
     *  records the gap. A refusal's problems are sanitized bundle text. */
    open: (id: string) => Promise<import('../main/services/bundle-view-session').ViewOpenResult>
    /** Close the open view; the live project does not reopen by itself. */
    close: () => Promise<import('../main/services/bundle-view-session').ViewCloseResult>
    /** The open view's banner facts, or null outside a view. */
    info: () => Promise<import('../main/ipc/bundle-view').BundleViewInfo | null>
    /** The open view's stubs, where the exporter withheld a row. */
    withheld: () => Promise<{ stubs: import('../core/bundle-import/view-marks').WithheldStub[]; total: number }>
    /** Which of these rows hold a value accepted on purpose (B1). */
    inexact: (ids: string[]) => Promise<Record<string, Array<'integer-beyond-2^53' | 'lone-surrogate'>>>
    /** B2e: the finished views, newest import first. */
    list: () => Promise<import('../core/bundle-import/views').ListedView[]>
    /** B2e: delete a finished view's folder; refused in a view. Codes only. */
    delete: (id: string) => Promise<import('../main/services/bundle-view-session').ViewDeleteResult>
    /** B2d-2: what the re-export dialog offers for a view. */
    reexportSigners: (id: string) => Promise<import('../main/ipc/bundle-view').ReexportChoices>
    /** B2d-2: re-check the choice, pick the output folder, re-export. Codes only. */
    reexport: (id: string, choice: import('../main/ipc/bundle-view').ReexportChoice) => Promise<import('../main/ipc/bundle-view').ReexportResult>
    /** B2d-2: stop the running re-export. */
    reexportCancel: () => Promise<{ ok: boolean }>
    /** The stage the running import has started. */
    onProgress: (cb: (progress: { stage: import('../core/bundle-import/import').ImportProgress }) => void) => () => void
  }
  visibility: {
    /** §22 disclosure signals, or null with no project open. */
    signals: () => Promise<{
      evidenceSeen: boolean
      transcriptSeen: boolean
      targetCount: 0 | 1 | 2
      lootSeen: boolean
      screenshotSeen: boolean
      httpFlowSeen: boolean
      loggedEver: boolean
      scopeObservationSeen: boolean
    } | null>
  }
  recording: {
    get: () => Promise<boolean>
    toggle: () => Promise<boolean>
    onChange: (cb: (recording: boolean) => void) => () => void
  }
  terminal: {
    spawn: (id: string, cols: number, rows: number, shellId?: string) =>
      Promise<{ pid: number; shell: string; shellLabel: string; hookSourced: boolean } & TerminalCastState>
    shells: () => Promise<Array<{ id: string; label: string; flavour: 'powershell' | 'posix' | 'none'; /** The executable, from the catalog: tells two shells with one name apart. */ command?: string }>>
    write: (id: string, data: string) => void
    resize: (id: string, cols: number, rows: number) => void
    /** Characters of this pane's output xterm has parsed (flow control). */
    ack: (id: string, chars: number) => void
    kill: (id: string) => void
    list: () => Promise<Array<{
      id: string; pid: number; lastActivity: number
      /** 2b per-pane chip: open cast stream; capacity continues in the next part. */
      recording: boolean; castBytes: number; castTruncated: boolean; paused: boolean; castStartedAt: number | null
      recordingReason?: 'no-project' | 'recording-failed'; recordingError?: string
      /** What the pane last did, so a tab adopted after navigation says it
       *  without waiting for the next command to end. */
      lastExit?: number; cwdFull?: string; running?: string
    }>>
    onData: (id: string, cb: (data: string) => void) => () => void
    onExit: (id: string, cb: (exitCode: number) => void) => () => void
    onCastState: (id: string, cb: (state: TerminalCastState) => void) => () => void
    replay: (eventId: string) => Promise<{ ok: boolean; command?: string; exitCode?: number; durationSec?: number; text?: string; bytes?: number; truncated?: boolean; error?: string }>
    replaySession: (eventId: string) => Promise<{ ok: boolean; text?: string; bytes?: number; truncated?: boolean; castPath?: string; events?: Array<[number, 'o', string]>; error?: string }>
    /** A discriminated union, not a bag of optionals: the handler returns
     *  either `{ ok: false, error }` or `{ ok: true, events, … }`, and it
     *  never returns `ok: true` without events. Typing it as
     *  `{ ok: boolean; events?: … }` meant `if (!r.ok) return` narrowed
     *  nothing, so the caller was handed `events: … | undefined` for a field
     *  `replayStore.open` requires — TS2322, which is how main stopped
     *  compiling. */
    replayAtTime: (atMs: number) => Promise<
      | { ok: true; events: Array<[number, 'o', string]>; truncated?: boolean; seekMs?: number }
      | { ok: false; error: string }
    >
  }
  overlay: {
    toggle: () => void
    hide: () => void
    isVisible: () => Promise<boolean>
    onVisibilityChanged: (cb: (visible: boolean) => void) => () => void
    moveToCorner: (corner: 'tl' | 'tr' | 'bl' | 'br') => void
    /** §8: turn HUD click-through ON from the action row (main owns the exits). */
    setPassThrough: (on: boolean) => void
    autosize?: (height: number, width?: number) => void
    quickMark?: () => void
    /** The project a marker draft belongs to; hand it back as `bind` on save. */
    beginMarker?: () => Promise<string | null>
    addMarker?: (input: { title?: string; notes?: string; at?: number; bind?: string }) => Promise<{ ok: boolean; id?: string; reason?: 'project-changed' }>
    releaseFocus?: () => void
    mouseEnter?: () => void
    mouseLeave?: () => void
  }
  /** The HUD's settings: machine-wide, not part of the project config. */
  hudPrefs: {
    get: () => Promise<HudPrefs>
    set: (partial: Partial<HudPrefs>) => Promise<HudPrefs>
    onChanged: (cb: (prefs: HudPrefs) => void) => () => void
  }
  operators: {
    list: () => Promise<OperatorInfo[]>
  }
  hooks: {
    detect: () => Promise<HookInfo[]>
    install: (hookId: string) => Promise<{ success: boolean; error?: string; message?: string }>
    installPreview: (hookId: string) => Promise<import('../core/hook-install-preview').HookInstallPreview | null>
    uninstall: (hookId: string) => Promise<{ success: boolean; error?: string; message?: string }>
    /** #175: what RedLog changed on this machine (core/hooks-manager LocalFootprint). */
    footprint: () => Promise<HostFootprint>
    /** #175: takes every hook line out; the CA step is left to the operator. */
    restoreFootprint: () => Promise<{ removed: string[]; footprint: HostFootprint }>
    /** Path B: put the capture CA with this SHA-1 in the system store, behind the OS's administrator prompt. */
    installSystemCa: (sha1: string) => Promise<CaInstallResult>
    /** Path B: take out the system CA install RedLog recorded under this SHA-1. */
    removeSystemCa: (sha1: string) => Promise<CaInstallResult>
    /** Save the capture CA as a .pem where the operator chooses. */
    exportCa: () => Promise<{ ok: true; path: string } | { ok: false; reason: 'no-ca' | 'cancelled' | 'failed'; error?: string }>
    /** Spec 052: what the SHELL will do — the machine's mode and the effective
     *  class lists, defaults with the operator's `redlog class` edits on top.
     *  `entries` say where each named command's mode came from; `problems` are
     *  what the compiler skipped or could not settle; `profiles` are the tool
     *  profiles it read, shipped first and then the plugins'. */
    terminalPolicy: () => Promise<{ mode: 'auto' | 'manual'; app: string; profiles: import('../core/terminal-class').TerminalProfile[] } & import('../core/terminal-class').CompiledClassPolicy>
    setTerminalApp: (value: string) => Promise<string>
    /** #879: take the block that loads a hook file RedLog no longer ships out of this shell's rc files. */
    removeRetiredLines: (hookId: string) => Promise<{ success: boolean; message: string; changed: string[] }>
  }
  tools: {
    /** #499 PR B: what was found where, per environment. Reads reports and the last lookup; looks nothing up. */
    detection: () => Promise<import('../core/tool-detection').ToolDetectionSnapshot>
    /** One PATH lookup of RedLog's own, unless a recent one already covered every executable (`settings-open`). */
    rescan: (reason: 'settings-open' | 'manual') => Promise<import('../core/tool-detection').ToolDetectionSnapshot>
  }
  runtime: {
    /** Spec 036: runtime dependencies + legacy hook references, answered without spawning processes. */
    preflight: () => Promise<RuntimePreflight>
    /** Run the install a preflight remediation describes (e.g. mitmproxy via uv).
     *  `needsPrereq` is set when the installer itself (uv/brew) is missing. */
    install: (id: RuntimePreflight['checks'][number]['id']) => Promise<{
      success: boolean
      message: string
      needsPrereq?: { command: string; url: string }
      cancelled?: boolean
    }>
    cancelInstall: (id: RuntimePreflight['checks'][number]['id']) => Promise<boolean>
  }
  plugins: {
    /** Catalog only: installing an integration does not enable AI capture. */
    officialAgents: () => Promise<import('../core/plugins/official-agents').OfficialAgentPlugin[]>
    installOfficialAgent: (agentKind: string) => Promise<import('../core/plugins/official-agents').OfficialAgentMutation>
    uninstallOfficialAgent: (agentKind: string) => Promise<import('../core/plugins/official-agents').OfficialAgentMutation>
    list: () => Promise<unknown[]>
    eventTypes: () => Promise<PluginEventType[]>
    reload: () => Promise<unknown>
    testSample: (text: string) => Promise<{
      masked: string; maskedSpans: number; truncated: boolean
      overran: string[]
      loot: Array<{ type: string; confidence: 'high' | 'medium' | 'low'; reported: boolean; pluginId?: string; patternName?: string }>
      target: { host: string | null; pluginId?: string; extractorName?: string }
      tags: Record<string, string>
    }>
    openFolder: () => Promise<void>
    setEnabled: (id: string, enabled: boolean) => Promise<unknown>
    grant: (id: string) => Promise<unknown>
    revoke: (id: string) => Promise<unknown>
  }
  pivots: {
    getActive: () => Promise<unknown[]>
    onChange: (cb: (pivots: Array<{ via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }>) => void) => () => void
  }
  storage: {
    /** A4: the open project's disk by store, and what the large-file cleanup
     *  would remove now. Null with no project open. */
    breakdown: () => Promise<import('../core/retention').StorageBreakdown | null>
    /** Remove the large sidecars no in-scope event points at, written no later
     *  than `upTo` — the newest the page was showing. Events stay. */
    cleanLarge: (upTo: number) => Promise<{ removed: number; freedBytes: number; failed: number }>
  }
  capture: {
    health: () => Promise<CaptureHealthInfo | null>
    /** Delete the commands set aside with no project (#255) — only those
     *  written no later than `upTo`, the newest the card was showing. */
    clearUnattributedSpool: (upTo: number) => Promise<{ removed: number; failed: number }>
    openPrerequisiteFix: (url: string) => Promise<{ ok: boolean; error?: string }>
  }
  wsl: {
    listDistros: () => Promise<WslDistro[]>
    getNetworkMode: () => Promise<'mirrored' | 'nat' | 'not-configured'>
    installHook: (distro: string, shell: string) => Promise<{ success: boolean; message: string }>
    installPreview: (distro: string, shell: string) => Promise<import('../core/hook-install-preview').HookInstallPreview | null>
    uninstallHook: (distro: string, shell: string) => Promise<{ success: boolean; message: string }>
    runDiagnostics: (distro: string) => Promise<WslDiagnosticResult>
  }
}

export interface RuntimePreflight {
  platform: string
  shell: { name: string; hookId: string } | null
  checks: Array<{
    id: 'python3' | 'curl' | 'mitmdump' | 'zsh' | 'bash' | 'pwsh' | 'powershell'
    found: boolean
    neededFor: string[]
    /** copyable install command, present when missing */
    remediation?: string
    remediationRequires?: { command: string; url: string }
  }>
  /** Windows only, and null when it could not be measured — never "fine".
   *  A Restricted policy stops `$PROFILE` loading, which is the one Windows
   *  failure that leaves the hook installed and the terminal silent. */
  powershell?: { shell: string; policy: string; blocksProfile: boolean } | null
  /** #175: macOS Screen Recording, read without prompting. `unknown` on macOS
   *  is not-determined (the first capture asks) and on Wayland the portal. */
  screenRecording?: import('../core/capture-health').CapturePrerequisite
}

export interface CaptureSourceInfo {
  id: string
  installed?: boolean
  /** hook id for hooks.install/uninstall; absent = nothing to install */
  hookId?: string
  /** config switch state; undefined = always on, no switch */
  enabled?: boolean
  /** dotted config path the switch writes */
  configPath?: string
  lastEventAt: number | null
  /** Can this source record right now. `error` = wired up and its own capture
   *  failed, distinct from `unset` (nothing installed/turned on) and from a DB
   *  write failure. There is no `idle`: how long ago it last recorded is
   *  `lastEventAt`, which is data, not a verdict. */
  state: 'ready' | 'unset' | 'off' | 'error'
  /** Why the capture failed, while the failure is still live. `kind:
   *  'paste'`: a pasted screenshot was not saved after its Undo window. */
  lastError?: { at: number; message: string; kind?: 'paste'; ref?: string; cause?: 'read-only' | 'disk-full' }
  /** `screenshot` only: periodic capture's state (C3.4). See
   *  PeriodicScreenshotStatus in core/capture-health. */
  periodic?: {
    state: 'off' | 'running' | 'paused' | 'suspended' | 'unavailable' | 'error'
    reason?: 'no-project' | 'read-only' | 'no-permission' | 'locked' | 'asleep'
    lastFrameAt?: number
    skippedUnchanged: number
    lastError?: { at: number; message: string }
  }
  /** `terminal` only (spec 052): terminals that have enrolled and how many of
   *  them are recording. Absent when none have. */
  enrolled?: { total: number; recording: number }
  /** `terminal` only (spec 052, FR-015): when a command last arrived from a
   *  terminal that is not one of RedLog's own panes, or null if one never
   *  has. An install is finished when this is set, not when a file was
   *  copied. */
  ownShellLastEventAt?: number | null
  /** `terminal` only: when one of them last arrived with its output captured. */
  ownShellOutputAt?: number | null
  /** `terminal` only: the shell that sent that last command. */
  ownShellName?: string | null
  /** E3: a plugin-contributed capture producer (pcap, a c2
   *  tailer). Display only — it never drives the recording verdict and, being
   *  optional/manual, is never surfaced as a "problem" to fix. */
  informational?: boolean
  /** Human label for an informational source (the plugin's own name). */
  label?: string
  /** Switched off and listed anyway. Together with a live producer it is the
   *  one combination that means the record is taking data nobody authorised. */
  disabled?: boolean
  /** AI rows only: the tool wrote a session recently and this source is not
   *  recording for the open project. Information, not a fault. */
  unrecordedActivityAt?: number
  /** E3: this plugin producer is heartbeating — the operator has it running. */
  running?: boolean
  stalled?: boolean
  /** #688: core/capture-health.ts CapturePrerequisite. */
  prerequisites?: Array<import('../core/capture-health').CapturePrerequisite>
}

export type PinsState =
  | { ok: true; ids: string[]; readOnly: boolean }
  | { ok: false; error: 'no-project' }

export type PinChange =
  | { ok: true; ids: string[] }
  | { ok: false; error: 'no-project' | 'project-read-only' | 'invalid-request' | 'pin-limit' }

export interface EventNote {
  note: string
  createdAt: number
  updatedAt: number
}

export interface CaptureHealthInfo {
  verdict: 'healthy' | 'partial' | 'dark'
  /** at least one source has ever produced a real event. NOT the REC switch —
   *  that is `window.redlog.recording`, which decides whether RedLog writes
   *  down what the sources produce. */
  hasRecorded: boolean
  sources: CaptureSourceInfo[]
  lastEventAt: number | null
  checkedAt: number
  lastDbError?: { source: string; at: number; message: string }
  /** write failures in this session, cumulative. `lastDbError` expires so the
   *  verdict can recover; this does not, because the gap in the record does
   *  not either. */
  dbErrorTotal: number
  dbErrorFirstAt: number | null
  /** commands typed while no project was open, set aside because no project
   *  could claim them (#255); null when there are none */
  unattributedSpool: { count: number; oldestAt: number; newestAt: number } | null
  lastSampleBroken?: { at: number; eventId: string; reason: string; eventTimestamp?: number }
  managedHttpProxy?: ManagedProxyStatus
}

export interface BrowserLaunchResult {
  ok: boolean
  pid?: number
  binary?: string
  args?: string[]
  profileDir?: string
  error?: string
  transport?: 'pipe' | 'none'
  product?: string
  /** Started, but RedLog cannot read it and is not recording it. */
  unrecorded?: boolean
  /** Why nothing is read over a pipe; 'not_chromium' for a Firefox. */
  reason?: 'no_answer' | 'disabled' | 'not_chromium'
  family?: 'chromium' | 'firefox'
  /** Firefox: whether the capture CA was imported into its profile. */
  caTrust?: 'imported' | 'no-certutil' | 'failed' | 'no-ca'
  /** Why it did not start; the UI says it in the operator's language. */
  code?: import('../main/services/browser-launcher').LaunchErrorCode
  /** The browser `code` is about. */
  name?: string
}

export interface ManagedProxyStatus {
  state: 'stopped' | 'starting' | 'running' | 'unavailable' | 'failed'
  url: string | null
  pid?: number
  error?: string
  errorReason?: import('../core/capture-health').ProxyFailureReason
  caPath?: string
  /** The CA file exists. Not a claim that anything trusts it. */
  certReady?: boolean
  caFingerprint?: { sha1: string; sha256: string }
  sourceInstance?: string
  verificationEvidence?: import('../core/http-verification-evidence').HttpVerificationEvidence | null
  verificationState?: import('../core/http-verification-evidence').HttpVerificationState
  httpsVerification?: import('../core/http-verify').HttpVerifyReport
  unsavedGapEvents?: number
}

export interface OperatorInfo {
  id: string
  name: string
  isPrimary: boolean
  createdAt: number
  revokedAt: number | null
  /** ed25519 public key for §5c key display; null if this operator never signed. */
  signerPubKey?: string | null
}

export interface CalendarReceiptInfo {
  calendar: string
  ok: boolean
  receiptB64?: string
  error?: string
  submittedAt: number
  upgraded?: boolean
  upgradedAt?: number | null
  upgradedBytes?: number
  /** Present once the calendar returns a browsable receipt. */
  url?: string
}

/** Air-gapped project: the network step was not attempted. */
export interface ChainSkipped { skipped: 'offline' }

export interface ChainAnchorInfo {
  id: string
  headEventId: string | null
  headHash: string
  eventCount: number
  calendarReceipts: CalendarReceiptInfo[]
  status: 'pending' | 'partial' | 'complete' | 'failed'
  createdAt: number
  completedAt: number | null
}

export interface RedLogConfigPartial {
  engagement?: { id?: string }
  operator?: { id?: string; name?: string }
  network?: { whitelist?: string[]; blacklist?: string[]; checkInterval?: number; ipMode?: 'dns' | 'http' | 'auto' }
  scope?: { warnOnViolation?: boolean; targets?: string[]; excludeTargets?: string[]; scopeFile?: string | null; personalDomains?: string[] }
  screenshot?: { quality?: number }
}

/** A plugin-registered event type, as `plugins:eventTypes` returns it. */
export interface PluginEventType {
  agentType: string
  label?: string
  lane?: string
  pluginId?: string
}
