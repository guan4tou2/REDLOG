export type KindTag = `${string}:${string}`
export type ActivityAction = 'command' | 'network' | 'conversation' | 'evidence' | 'security' | 'system' | 'other'
export type LaneId = 'shell' | 'agent' | 'http_navigation' | 'scanner' | 'browser' | 'dns' | 'pivot'
  | 'screenshot' | 'file_transfer' | 'credential_use' | 'c2_checkin' | 'marker' | 'loot' | 'cleanup' | 'scope' | 'process' | 'system'
export type BandId = 'commands' | 'traffic' | 'artifacts' | 'signals'

type PairKey = 'command-id' | 'terminal-pid-command' | 'tool-pair' | 'terminal' | 'agent-session'
  | 'flow-id' | 'socket' | 'pid' | 'global' | 'pivot-route' | 'c2-route' | 'data-range' | 'source'
type OpenMeaning = 'not-seen-ended' | 'until-next-start' | 'detected-at' | 'unknown-before'

export interface IntervalDef {
  id: string
  role: 'action' | 'effect' | 'state' | null
  start: readonly KindTag[]
  end: readonly KindTag[]
  members?: readonly KindTag[]
  supersededBy?: readonly KindTag[]
  groupSupersededBy?: readonly KindTag[]
  valueField?: string
  key: PairKey
  fallbackKey?: PairKey
  open: OpenMeaning | null
  startWhen?: Readonly<{ field: string; equals: string }>
  endWhen?: Readonly<{ field: string; equals: string }>
}

export interface StateDef {
  id: string
  transitions: readonly KindTag[]
  valueField: string
  valueFieldByKind?: Readonly<Partial<Record<KindTag, string>>>
  groupBy: 'global' | 'terminal'
}

export type Role = 'action' | 'effect' | 'state' | 'record-fact' | 'annotation'
type Shape = 'point' | 'start' | 'end' | 'chunk' | 'span-in-data' | 'transition'
export type KindFamily = 'commands' | 'traffic' | 'ai' | 'artifacts' | 'signals' | 'record'
type PauseRule = 'gated' | 'exempt' | 'gated-by-observation'
/** Shared spelling. An observed source label does not grant a producer class. */
export const BUILTIN_TERMINAL_TAG = 'builtin-terminal'
type ProducerClass = 'shell' | typeof BUILTIN_TERMINAL_TAG | 'http-proxy' | 'pcap-agent' | 'plugin' | 'remote'
  | 'agent-tools' | 'legacy' | 'in-process' | 'derived'
export type CauseRule = 'none' | 'lifecycle' | 'flow' | 'socket' | 'derived' | 'trigger' | 'candidate'
type TitleId = KindTag | 'plugin-label'
export type ReaderId = 'text-output' | 'terminal-recording' | 'http-exchange' | 'image' | 'file'
  | 'packet-flow' | 'ai-transcript' | 'record-fact' | 'note' | 'fields'
type ContentRule = 'relay-output' | 'cast-span' | 'body-ref' | 'chunk' | 'transcript' | 'image' | 'stored-file' | 'external-file'
type BadgeId = 'anchor' | 'evidence' | 'sample-broken'
type RowRuleId = 'shell-plumbing' | 'streamed-output'

export interface KindRow {
  agentType: string
  data: Readonly<Record<string, unknown>>
}

export interface KindDef {
  readonly id: KindTag
  readonly status: 'active' | 'legacy'
  readonly legacy?: Readonly<{ lastWrittenIn: string | null; reason: string }>
  readonly familyReason?: string
  readonly role: Role
  readonly shape: Shape
  readonly tier: 'chained' | 'logged'
  readonly pause: PauseRule
  readonly writers: readonly ProducerClass[]
  readonly identity: Readonly<{ terminal: boolean; command: boolean; flow: boolean; agentSession: boolean }>
  readonly cause: CauseRule
  readonly scopeSignal: boolean
  readonly annotation?: Readonly<{ attachesTo: 'cause' | 'time' | 'event' }>
  readonly appliesRange?: Readonly<{ from: string; to: string }>
  readonly title: TitleId
  readonly labelKey: string
  readonly lane: LaneId
  readonly band: BandId
  readonly family: KindFamily
  readonly activity: Readonly<{ group: 'command' | 'tool' | 'http' | 'message' | 'event'; action: ActivityAction }>
  readonly reader: ReaderId
  readonly content: readonly ContentRule[]
  readonly badges: readonly BadgeId[]
  readonly transcript: 'command' | 'output' | 'ai' | 'http' | 'marker' | 'loot' | null
  readonly counts: Readonly<{ work: boolean; total: boolean }>
  readonly housekeeping: 'never' | 'always' | RowRuleId
  readonly export: Readonly<{
    attachment: 'screenshot' | 'artifact' | 'cast' | 'transcript' | null
    summary: 'pause' | 'gap' | 'recovery' | null
    har: 'flow' | 'companion' | null
  }>
  readonly invalidates: readonly ('scope' | 'config')[]
}

export interface PluginKindDecl {
  kind: string
  label: string
  reader?: string
}

export interface PluginKind extends KindDef {
  readonly pluginId: string
  readonly label: string
}
