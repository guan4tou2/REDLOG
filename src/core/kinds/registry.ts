import { kindTagOf } from './tag'
import { BUILTIN_TERMINAL_TAG } from './types'
import type { BandId, KindDef, KindRow, KindTag, LaneId, PluginKind } from './types'

export const KIND_REGISTRY_VERSION = 1

export const LANE_DEFS = {
  shell: { labelKey: 'timeline.shell', band: 'commands' },
  agent: { labelKey: 'timeline.agent', band: 'commands' },
  process: { labelKey: 'timeline.process', band: 'commands' },
  http_navigation: { labelKey: 'timeline.http', band: 'traffic' },
  scanner: { labelKey: 'timeline.scanner', band: 'traffic' },
  browser: { labelKey: 'timeline.browser', band: 'traffic' },
  dns: { labelKey: 'timeline.dns', band: 'traffic' },
  pivot: { labelKey: 'timeline.pivot', band: 'traffic' },
  c2_checkin: { labelKey: 'timeline.c2Checkin', band: 'traffic' },
  screenshot: { labelKey: 'timeline.screenshot', band: 'artifacts' },
  file_transfer: { labelKey: 'timeline.files', band: 'artifacts' },
  loot: { labelKey: 'timeline.loot', band: 'artifacts' },
  credential_use: { labelKey: 'timeline.credentialUse', band: 'signals' },
  marker: { labelKey: 'timeline.markers', band: 'signals' },
  cleanup: { labelKey: 'timeline.cleanup', band: 'signals' },
  scope: { labelKey: 'timeline.scope', band: 'signals' },
  system: { labelKey: 'timeline.system', band: 'signals' }
} as const satisfies Record<LaneId, { labelKey: string; band: BandId }>

type KindOptions =
  Pick<KindDef, 'family' | 'lane' | 'labelKey' | 'role' | 'writers'>
  & Partial<Pick<KindDef, 'legacy' | 'familyReason' | 'shape' | 'tier' | 'pause' | 'cause' |
    'scopeSignal' | 'appliesRange' | 'reader' | 'content' | 'badges' | 'transcript' | 'housekeeping' | 'invalidates'>>
  & Partial<KindDef['identity']>
  & {
    action: KindDef['activity']['action']
    group?: KindDef['activity']['group']
    annotation?: NonNullable<KindDef['annotation']>['attachesTo']
    work?: boolean
    delivery?: Partial<KindDef['export']>
  }

function kind<T extends KindTag>(id: T, base: KindOptions, overrides?: Partial<KindOptions>): KindDef & { id: T } {
  const config = { ...base, ...overrides }
  return {
    id,
    status: config.legacy ? 'legacy' : 'active',
    legacy: config.legacy,
    familyReason: config.familyReason,
    role: config.role,
    shape: config.shape ?? 'point',
    tier: config.tier ?? 'chained',
    pause: config.pause ?? 'gated',
    writers: config.writers,
    identity: {
      terminal: config.terminal ?? false,
      command: config.command ?? false,
      flow: config.flow ?? false,
      agentSession: config.agentSession ?? false
    },
    cause: config.cause ?? 'none',
    scopeSignal: config.scopeSignal ?? false,
    annotation: config.annotation ? { attachesTo: config.annotation } : undefined,
    appliesRange: config.appliesRange,
    title: id,
    labelKey: config.labelKey,
    lane: config.lane,
    band: LANE_DEFS[config.lane].band,
    family: config.family,
    activity: { group: config.group ?? 'event', action: config.action },
    reader: config.reader ?? 'fields',
    content: config.content ?? [],
    badges: config.badges ?? [],
    transcript: config.transcript ?? null,
    counts: { work: config.work ?? true, total: true },
    housekeeping: config.housekeeping ?? 'never',
    export: { attachment: null, summary: null, har: null, ...config.delivery },
    invalidates: config.invalidates ?? []
  }
}

// The frozen kind-specific tier, lane, action and work answers seed this
// registry. Interval edges and annotation roles follow Spec 072 D6.
const defaults = {
  agent: {
    family: 'ai', lane: 'agent', labelKey: 'timeline.agent', role: 'record-fact', action: 'conversation',
    writers: ['in-process', 'legacy'], agentSession: true, transcript: 'ai',
  },
  browser: {
    family: 'traffic', lane: 'browser', labelKey: 'timeline.browser', role: 'effect', action: 'network',
    reader: 'text-output', writers: ['in-process', 'legacy'],
  },
  cleanup: {
    family: 'signals', lane: 'cleanup', labelKey: 'timeline.cleanup', role: 'annotation', action: 'system',
    work: false, cause: 'derived', writers: ['derived'], annotation: 'cause',
  },
  credential_use: {
    family: 'signals', lane: 'credential_use', labelKey: 'timeline.credentialUse', role: 'annotation',
    action: 'other', cause: 'derived', writers: ['derived'], annotation: 'cause',
  },
  dns: {
    family: 'traffic', lane: 'dns', labelKey: 'timeline.dns', role: 'effect', tier: 'logged', action: 'network',
    cause: 'socket', writers: ['http-proxy', 'legacy'],
  },
  file_transfer: {
    family: 'artifacts', lane: 'file_transfer', labelKey: 'timeline.files', role: 'effect', action: 'other',
    writers: ['in-process', 'legacy'],
  },
  marker: {
    family: 'signals', lane: 'marker', labelKey: 'timeline.markers', role: 'annotation', pause: 'exempt',
    action: 'evidence', reader: 'note', writers: ['in-process', 'agent-tools', 'legacy'], transcript: 'marker',
  },
  pcap: {
    family: 'traffic', lane: 'scanner', labelKey: 'pcap', role: 'effect', tier: 'logged', action: 'network',
    reader: 'packet-flow', writers: ['pcap-agent', 'legacy'],
  },
  // Decision 2026-12-25 §1 (#176): ingest no longer derives pivot rows; the
  // tunnels a command opens are read from the command rows for display. The
  // rows older projects hold stay readable and verifiable.
  pivot: {
    family: 'signals', lane: 'pivot', labelKey: 'timeline.pivot', role: 'annotation', action: 'other',
    cause: 'derived', writers: ['legacy'], annotation: 'cause',
    legacy: { lastWrittenIn: '0.20.0-rc.3', reason: 'Replaced by tunnels read from the command rows (decision 2026-12-25 §1).' },
  },
  process: {
    family: 'commands', lane: 'process', labelKey: 'timeline.process', role: 'effect', tier: 'logged',
    action: 'system', writers: ['in-process', 'legacy'],
  },
  scanner: {
    family: 'traffic', lane: 'scanner', labelKey: 'timeline.scanner', role: 'effect', action: 'network',
    writers: ['http-proxy', 'legacy'],
  },
  shell: {
    family: 'commands', lane: 'shell', labelKey: 'timeline.shell', role: 'action', action: 'command',
    writers: ['shell', BUILTIN_TERMINAL_TAG, 'remote', 'legacy'], terminal: true,
  },
  system: {
    family: 'record', lane: 'system', labelKey: 'timeline.system', role: 'record-fact', pause: 'exempt',
    action: 'system', reader: 'record-fact', work: false, writers: ['in-process'],
  },
  terminal: { family: 'commands', lane: 'system', labelKey: 'terminal', role: 'action', action: 'other', writers: ['legacy'] },
} as const satisfies Record<string, KindOptions>

export const KINDS = [
  kind('agent:*', defaults.agent, {
    role: 'effect', writers: ['agent-tools', 'legacy'], reader: 'ai-transcript', content: ['transcript'],
    familyReason: 'Open subtype branch of the transcript adapter.',
  }),
  kind('agent:api_error', defaults.agent, { family: 'record', reader: 'record-fact' }),
  kind('agent:assistant_message', defaults.agent, {
    role: 'effect', writers: ['in-process', 'agent-tools', 'legacy'], group: 'message', reader: 'ai-transcript',
    content: ['transcript'],
  }),
  kind('agent:away_summary', defaults.agent, {
    role: 'effect', writers: ['in-process', 'agent-tools', 'legacy'], group: 'message', reader: 'ai-transcript',
    content: ['transcript'],
  }),
  kind('agent:compact_summary', defaults.agent, {
    role: 'effect', writers: ['in-process', 'agent-tools', 'legacy'], group: 'message', reader: 'ai-transcript',
    content: ['transcript'],
  }),
  kind('agent:model_refusal', defaults.agent, { family: 'record', reader: 'record-fact' }),
  kind('agent:session_end', defaults.agent, { role: 'state', shape: 'end' }),
  kind('agent:thinking', defaults.agent, {
    role: 'effect', tier: 'logged', writers: ['in-process', 'agent-tools', 'legacy'], group: 'message',
    reader: 'ai-transcript', content: ['transcript'],
  }),
  kind('agent:tool_call', defaults.agent, {
    role: 'action', shape: 'start', writers: ['in-process', 'agent-tools', 'legacy'], action: 'command',
    group: 'tool', reader: 'ai-transcript', cause: 'lifecycle', content: ['transcript'],
  }),
  kind('agent:tool_interrupted', defaults.agent, {
    role: 'action', shape: 'end', writers: ['in-process', 'agent-tools', 'legacy'], group: 'tool',
    reader: 'ai-transcript', cause: 'lifecycle', content: ['transcript'],
  }),
  kind('agent:tool_result', defaults.agent, {
    role: 'action', shape: 'end', writers: ['in-process', 'agent-tools', 'legacy'], action: 'command',
    group: 'tool', reader: 'ai-transcript', cause: 'lifecycle', content: ['transcript'],
  }),
  kind('agent:transcript_capture_started', defaults.agent, { role: 'state', shape: 'start' }),
  kind('agent:transcript_compacted', defaults.agent, { family: 'record', reader: 'record-fact' }),
  kind('agent:transcript_parent_missing', defaults.agent, { family: 'record', reader: 'record-fact' }),
  kind('agent:transcript_schema_drift', defaults.agent, { family: 'record', reader: 'record-fact' }),
  kind('agent:transcript_snapshot', defaults.agent, {
    family: 'record', reader: 'record-fact', delivery: { attachment: 'transcript' },
  }),
  kind('agent:transcript_tool_gap', defaults.agent, { family: 'record', reader: 'record-fact' }),
  kind('agent:user_message', defaults.agent, {
    role: 'effect', writers: ['in-process', 'agent-tools', 'legacy'], group: 'message', reader: 'ai-transcript',
    content: ['transcript'],
  }),

  kind('browser:console_debug', defaults.browser),
  kind('browser:console_error', defaults.browser),
  kind('browser:console_info', defaults.browser),
  kind('browser:console_log', defaults.browser),
  kind('browser:console_trace', defaults.browser),
  kind('browser:console_warn', defaults.browser),
  kind('browser:exception', defaults.browser),
  kind('browser:log_entry', defaults.browser),

  kind('cleanup:attr_hide', defaults.cleanup),
  kind('cleanup:file_shred', defaults.cleanup),
  kind('cleanup:history_clear', defaults.cleanup),
  kind('cleanup:log_clear', defaults.cleanup),
  kind('cleanup:timestomp', defaults.cleanup),

  kind('credential_use:api_key', defaults.credential_use),
  kind('credential_use:auth_header', defaults.credential_use),
  kind('credential_use:basic_auth', defaults.credential_use),
  kind('credential_use:bearer_token', defaults.credential_use),
  kind('credential_use:digest', defaults.credential_use),
  kind('credential_use:form_login', defaults.credential_use),
  kind('credential_use:negotiate', defaults.credential_use),
  kind('credential_use:ntlm', defaults.credential_use),
  kind('credential_use:password_flag', defaults.credential_use),
  kind('credential_use:session_cookie', defaults.credential_use),
  kind('credential_use:url_userinfo', defaults.credential_use),

  kind('dns:dns_query', defaults.dns, { scopeSignal: true }),
  kind('dns:dns_response', defaults.dns),

  kind('external:*', {
    family: 'signals', lane: 'system', labelKey: 'external', role: 'effect', writers: ['legacy'], action: 'other',
    familyReason: 'Arbitrary subtype accepted by the legacy external ingest door.',
  }),

  kind('file_transfer:artifact_added', defaults.file_transfer, {
    role: 'action', reader: 'file', content: ['stored-file'], delivery: { attachment: 'artifact' },
  }),
  kind('file_transfer:download', defaults.file_transfer, {
    family: 'signals', role: 'annotation', writers: ['derived'], cause: 'derived', annotation: 'cause',
  }),
  kind('file_transfer:file_created', defaults.file_transfer, { reader: 'file', cause: 'candidate' }),
  kind('file_transfer:file_deleted', defaults.file_transfer, { reader: 'file', cause: 'candidate' }),
  kind('file_transfer:file_modified', defaults.file_transfer, { reader: 'file', cause: 'candidate' }),
  kind('file_transfer:upload', defaults.file_transfer, {
    family: 'signals', role: 'annotation', writers: ['derived'], cause: 'derived', annotation: 'cause',
  }),

  kind('http_navigation:navigation', {
    family: 'traffic', lane: 'http_navigation', labelKey: 'timeline.http', role: 'effect',
    writers: ['in-process', 'legacy'], action: 'other', cause: 'socket',
  }),

  kind('loot:credential_detected', {
    family: 'artifacts', lane: 'loot', labelKey: 'timeline.loot', role: 'annotation', writers: ['derived'],
    action: 'evidence', cause: 'derived', annotation: 'cause', transcript: 'loot',
  }),

  kind('marker:', defaults.marker, { annotation: 'time' }),
  kind('marker:amended', defaults.marker, { annotation: 'event' }),

  kind('pcap:connection_attempt', defaults.pcap),
  kind('pcap:connection_established', defaults.pcap),
  kind('pcap:connection_refused', defaults.pcap),
  kind('pcap:port_scan', defaults.pcap),
  kind('pcap:udp_flow', defaults.pcap),

  kind('pivot:agent_connect', defaults.pivot, { shape: 'start' }),
  kind('pivot:closed', defaults.pivot, { shape: 'end' }),
  kind('pivot:interactive', defaults.pivot, { shape: 'start' }),
  kind('pivot:port_forward', defaults.pivot, { shape: 'start' }),
  kind('pivot:proxied', defaults.pivot, { shape: 'start' }),
  kind('pivot:route_add', defaults.pivot, { shape: 'start' }),
  kind('pivot:socks_up', defaults.pivot, { shape: 'start' }),
  kind('pivot:tunnel_start', defaults.pivot, { shape: 'start' }),

  kind('process:process_exit', defaults.process, { shape: 'end' }),
  kind('process:process_spawn', defaults.process, { shape: 'start' }),

  kind('scanner:c2_checkin', defaults.scanner, { lane: 'c2_checkin', writers: ['plugin', 'legacy'], reader: 'packet-flow' }),
  kind('scanner:c2_pivot', defaults.scanner, {
    lane: 'c2_checkin', role: 'state', shape: 'transition', writers: ['plugin', 'legacy'], reader: 'packet-flow',
  }),
  kind('scanner:c2_task', defaults.scanner, { lane: 'c2_checkin', writers: ['plugin', 'legacy'], reader: 'packet-flow' }),
  kind('scanner:capture_gap', defaults.scanner, {
    family: 'record', role: 'record-fact', shape: 'span-in-data', reader: 'record-fact',
    delivery: { summary: 'gap' },
  }),
  kind('scanner:connection', defaults.scanner, {
    shape: 'start', writers: ['in-process', 'legacy'], reader: 'packet-flow', cause: 'socket',
  }),
  kind('scanner:connection_end', defaults.scanner, { shape: 'end', writers: ['in-process', 'legacy'], reader: 'packet-flow' }),
  kind('scanner:cookie_change', defaults.scanner, { tier: 'logged' }),
  kind('scanner:http_error', defaults.scanner, {
    shape: 'end', tier: 'logged', group: 'http', reader: 'http-exchange', cause: 'flow',
    delivery: { har: 'companion' }, flow: true, transcript: 'http',
  }),
  kind('scanner:http_request_dropped', defaults.scanner, {
    shape: 'end', tier: 'logged', reader: 'http-exchange', cause: 'flow', flow: true, transcript: 'http',
  }),
  kind('scanner:http_request_start', defaults.scanner, {
    shape: 'start', tier: 'logged', group: 'http', reader: 'http-exchange', cause: 'flow', scopeSignal: true,
    content: ['body-ref'], delivery: { har: 'flow' }, flow: true, transcript: 'http',
  }),
  kind('scanner:http_response', defaults.scanner, {
    shape: 'end', tier: 'logged', group: 'http', reader: 'http-exchange', cause: 'flow', content: ['body-ref'],
    delivery: { har: 'flow' }, flow: true, transcript: 'http',
  }),
  kind('scanner:http_response_chunk', defaults.scanner, {
    shape: 'chunk', tier: 'logged', pause: 'gated-by-observation', group: 'http', reader: 'http-exchange',
    cause: 'flow', content: ['body-ref'], delivery: { har: 'companion' }, flow: true, transcript: 'http',
  }),
  kind('scanner:packet_flow', defaults.scanner, { writers: ['plugin', 'legacy'], reader: 'packet-flow' }),
  kind('scanner:pcap_segment', defaults.scanner, { writers: ['plugin', 'legacy'], reader: 'file', content: ['external-file'] }),
  kind('scanner:tcp_end', defaults.scanner, {
    tier: 'logged', reader: 'http-exchange', cause: 'flow', delivery: { har: 'companion' }, flow: true,
    transcript: 'http',
  }),
  kind('scanner:tcp_message', defaults.scanner, {
    shape: 'chunk', tier: 'logged', pause: 'gated-by-observation', reader: 'http-exchange', cause: 'flow',
    scopeSignal: true, content: ['body-ref'], delivery: { har: 'companion' }, flow: true, transcript: 'http',
  }),
  kind('scanner:websocket_end', defaults.scanner, {
    tier: 'logged', group: 'http', reader: 'http-exchange', cause: 'flow', delivery: { har: 'companion' },
    flow: true, transcript: 'http',
  }),
  kind('scanner:ws_message', defaults.scanner, {
    shape: 'chunk', tier: 'logged', pause: 'gated-by-observation', group: 'http', reader: 'http-exchange',
    cause: 'flow', scopeSignal: true, content: ['body-ref'], delivery: { har: 'companion' }, flow: true,
    transcript: 'http',
  }),

  kind('screenshot:', {
    family: 'artifacts', lane: 'screenshot', labelKey: 'timeline.screenshot', role: 'effect',
    writers: ['in-process', 'legacy'], action: 'evidence', reader: 'image', cause: 'trigger', content: ['image'],
    delivery: { attachment: 'screenshot' },
  }),

  kind('shell:capture_resumed', defaults.shell, { role: 'state', shape: 'end', reader: 'record-fact', transcript: 'command' }),
  kind('shell:capture_stopped', defaults.shell, { role: 'state', shape: 'start', reader: 'record-fact', transcript: 'command' }),
  kind('shell:command', defaults.shell, {
    writers: ['legacy'], housekeeping: 'shell-plumbing', cause: 'lifecycle',
    legacy: { lastWrittenIn: null, reason: 'Pre-pairing shell command row.' }, command: true,
    transcript: 'command',
  }),
  kind('shell:command_boundary', defaults.shell, {
    shape: 'end', reader: 'record-fact', writers: ['in-process', 'shell', BUILTIN_TERMINAL_TAG, 'remote', 'legacy'],
    cause: 'lifecycle', delivery: { summary: 'recovery' }, command: true, transcript: 'command',
  }),
  kind('shell:command_end', defaults.shell, {
    shape: 'end', pause: 'gated-by-observation',
    writers: ['in-process', 'shell', BUILTIN_TERMINAL_TAG, 'remote', 'legacy'], group: 'command',
    reader: 'text-output', housekeeping: 'shell-plumbing', cause: 'lifecycle',
    content: ['relay-output', 'cast-span', 'body-ref'], command: true, transcript: 'command',
  }),
  kind('shell:command_output', defaults.shell, {
    shape: 'chunk', pause: 'gated-by-observation', group: 'command', reader: 'text-output',
    housekeeping: 'streamed-output', cause: 'lifecycle', content: ['chunk'], command: true, transcript: 'output',
  }),
  kind('shell:command_start', defaults.shell, {
    shape: 'start', group: 'command', reader: 'text-output', housekeeping: 'shell-plumbing', cause: 'lifecycle',
    scopeSignal: true, command: true, transcript: 'command',
  }),
  kind('shell:session_end', defaults.shell, {
    role: 'state', shape: 'end', writers: ['in-process', 'shell', BUILTIN_TERMINAL_TAG, 'remote', 'legacy'],
    reader: 'terminal-recording', work: false, cause: 'lifecycle',
    delivery: { attachment: 'cast', summary: 'recovery' }, transcript: 'command',
  }),
  kind('shell:session_output', defaults.shell, {
    role: 'effect', shape: 'chunk', pause: 'gated-by-observation', reader: 'text-output', cause: 'lifecycle',
    content: ['chunk'], transcript: 'output',
  }),
  kind('shell:session_start', defaults.shell, {
    role: 'state', shape: 'start', writers: ['in-process', 'shell', BUILTIN_TERMINAL_TAG, 'remote', 'legacy'],
    reader: 'terminal-recording', work: false, housekeeping: 'always', transcript: 'command',
  }),
  kind('shell:wsl_test', defaults.shell, { reader: 'record-fact', transcript: 'command' }),

  kind('system:active_target_changed', defaults.system, { role: 'state', shape: 'transition' }),
  kind('system:agent_transcript_pruned', defaults.system),
  kind('system:anchor_failed', defaults.system, { badges: ['anchor'] }),
  kind('system:api_started', defaults.system, {
    writers: ['legacy'], housekeeping: 'always',
    legacy: { lastWrittenIn: '0.14.2', reason: 'Replaced by the session start record.' },
  }),
  kind('system:body_evicted', defaults.system, { appliesRange: { from: 'applies_from', to: 'applies_to' } }),
  kind('system:bookmarks_pruned', defaults.system, {
    writers: ['legacy'], appliesRange: { from: 'applies_from', to: 'applies_to' },
    legacy: { lastWrittenIn: '0.19.0 development', reason: 'The bookmarks sweep was removed.' },
  }),
  // #15: the opt-in scope guard refused an AI tool call before it ran
  // (api-server.ts /api/agent/guard). Identifiers, the tool and the target
  // only; the call's input stays in the transcript.
  kind('system:agent_call_blocked', defaults.system),
  kind('system:browser_launched', defaults.system),
  kind('system:capture_gap', defaults.system, { shape: 'span-in-data', delivery: { summary: 'gap' } }),
  kind('system:cast_evicted', defaults.system, { badges: ['evidence'] }),
  kind('system:cast_pruned', defaults.system, { badges: ['evidence'] }),
  kind('system:chain_sample_broken', defaults.system, { badges: ['sample-broken'] }),
  kind('system:config_changed', defaults.system, { invalidates: ['scope', 'config'] }),
  kind('system:connection_capture_started', defaults.system),
  kind('system:connection_monitor_saturated', defaults.system),
  kind('system:delivery_mark', defaults.system),
  kind('system:delivery_rule', defaults.system),
  kind('system:export_sealed', defaults.system),
  kind('system:http_body_pruned', defaults.system),
  kind('system:http_proxy_failed', defaults.system, { role: 'state', shape: 'transition' }),
  kind('system:http_proxy_orphan_reclaimed', defaults.system),
  kind('system:http_proxy_started', defaults.system, { role: 'state', shape: 'transition' }),
  kind('system:http_proxy_stopped', defaults.system, { role: 'state', shape: 'transition' }),
  kind('system:ip_verdict', defaults.system, { role: 'state', shape: 'transition' }),
  kind('system:logged_tier_digest', defaults.system),
  kind('system:opsec_airgap', defaults.system, { role: 'state', shape: 'transition' }),
  kind('system:opsec_state_changed', defaults.system, { role: 'state', shape: 'transition' }),
  kind('system:process_monitor_ps_unavailable', defaults.system, { tier: 'logged' }),
  kind('system:process_monitor_saturated', defaults.system, { tier: 'logged' }),
  kind('system:producer_heartbeat', defaults.system, {
    writers: ['legacy'],
    legacy: { lastWrittenIn: null, reason: 'FR-007 keeps old plugin heartbeats on the legacy ingress.' },
  }),
  kind('system:raw_transcripts_approved', defaults.system),
  kind('system:redacted', defaults.system),
  kind('system:recording_paused', defaults.system, { role: 'state', shape: 'start', delivery: { summary: 'pause' } }),
  kind('system:recording_resumed', defaults.system, { role: 'state', shape: 'end' }),
  kind('system:retention_pruned_logged', defaults.system, { appliesRange: { from: 'applies_from', to: 'applies_to' } }),
  kind('system:sanitized', defaults.system, {
    writers: ['legacy'], appliesRange: { from: 'applies_from', to: 'applies_to' },
    legacy: { lastWrittenIn: '0.20.0-rc.3', reason: 'The sanitize action was retired (Spec 077 T055); its replacements are applied from delivery_replacements.' },
  }),
  kind('system:scope_cleared', defaults.system, { family: 'signals', lane: 'scope', invalidates: ['scope'] }),
  kind('system:scope_recomputed', defaults.system, { family: 'signals', lane: 'scope', invalidates: ['scope'] }),
  kind('system:scope_violation', defaults.system, {
    family: 'signals', lane: 'scope', role: 'annotation', writers: ['derived'], action: 'security',
    cause: 'derived', annotation: 'cause', invalidates: ['scope'],
  }),
  kind('system:screenshot_deleted', defaults.system, { badges: ['evidence'] }),
  kind('system:screenshot_evicted', defaults.system, { badges: ['evidence'] }),
  kind('system:screenshot_pruned', defaults.system, { badges: ['evidence'] }),
  kind('system:session_start', defaults.system, { role: 'state', shape: 'start', housekeeping: 'always' }),
  kind('system:signing_key_added', defaults.system),
  kind('system:update_completed', defaults.system),
  kind('system:update_not_applied', defaults.system),
  kind('system:update_pending', defaults.system),

  kind('terminal:*', defaults.terminal, {
    familyReason: 'Legacy CLI terminal records have open subtypes.',
  }),
  kind('terminal:session_start', defaults.terminal, {
    work: false, housekeeping: 'always',
    legacy: { lastWrittenIn: null, reason: 'Legacy terminal records kept for older projects.' },
  }),
] as const

export type KindId = typeof KINDS[number]['id']

export const TIER_CHANGES: readonly Readonly<{
  kind: KindId
  from: KindDef['tier']
  to: KindDef['tier']
  since: number
  decision: string
}>[] = []

const byKind: ReadonlyMap<KindTag, KindDef> = new Map(KINDS.map(def => [def.id, def]))

export function exactKind(id: KindTag): KindDef | undefined {
  return byKind.get(id)
}

export function kindOf(row: KindRow, plugins?: ReadonlyMap<KindTag, PluginKind>): KindDef | PluginKind | undefined {
  const id = kindTagOf(row.agentType, row.data)
  return exactKind(id) ?? plugins?.get(id) ?? exactKind(`${row.agentType}:*`)
}
