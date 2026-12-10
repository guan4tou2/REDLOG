import { createHash } from 'node:crypto'
import { operationPairKey, sourceSessionKey } from './operation-pair-key'
import type { RedLogEvent } from './db/event-types'
import { SCOPE_VIOLATION_SUBTYPE } from './scope-vocabulary'
import type { ActivityAction, ActivityKind, ToolAction } from './activity-contract'

type Source = Pick<RedLogEvent, 'id' | 'engagementId' | 'sessionId' | 'agentType' | 'data'>
const SHELL = new Set(['command_start', 'command_end', 'command_output', 'command'])
// The interactive session a command opened (`hooks/redlog-session.py`: `ssh
// host`, a wrapped `nc -lvnp`). Its rows carry that command's `command_id`.
const SESSION = new Set(['session_start', 'session_output', 'session_end'])
const TOOLS = new Set(['tool_call', 'tool_result', 'tool_interrupted'])
// `ws_message`, not the addon's hook name `websocket_message`; nothing writes a
// `websocket_start` (hooks/mitmproxy-addon.py).
export const HTTP = new Set(['http_request_start', 'http_response', 'http_response_chunk', 'http_error', 'ws_message', 'websocket_end'])
export const HTTP_AGENT = 'scanner'
const MESSAGES = new Set(['user_message', 'assistant_message', 'thinking', 'compact_summary', 'away_summary'])

/** Derived identity only. Payload text, target, time, query, page and pairing state
 * never participate. Missing producer identity remains Event-addressable. */
export function activityKey(event: Source): string {
  const d = event.data, sub = String(d.subtype ?? '')
  let kind: ActivityKind = 'event'
  let tuple: unknown[] = ['act1', kind, event.engagementId, event.id]
  const pair = operationPairKey(event)
  // Asked once here. `operationKey` below asks it again of its own row, because
  // it also has to recognise a command row this function could not pair.
  const shell = event.agentType === 'shell'
  if (pair && ((shell && SHELL.has(sub)) || (event.agentType === 'agent' && TOOLS.has(sub)))) {
    kind = shell ? 'command' : 'tool'
    tuple = ['act1', kind, pair]
  } else if (event.agentType === HTTP_AGENT && HTTP.has(sub) && event.engagementId && event.sessionId && typeof d.flow_id === 'string' && d.flow_id) {
    kind = 'http'
    tuple = ['act1', kind, event.engagementId, event.sessionId, event.agentType, typeof d.source === 'string' ? d.source : '', d.flow_id]
  } else if (event.agentType === 'agent' && MESSAGES.has(sub) && typeof d.transcript_uuid === 'string' && d.transcript_uuid) {
    const session = sourceSessionKey(event)
    if (session) { kind = 'message'; tuple = ['act1', kind, session, d.transcript_uuid] }
  }
  return JSON.stringify(tuple)
}

/** The operation a delivery decision applies to (Spec 077 FR-008, plan D32).
 *
 *  An operation is a shell command, an HTTP exchange or an AI tool call, and its
 *  key is the identity the Activity page already groups by: `activityKey`'s
 *  `http` and `tool` arms, returned unchanged, so search, the Activity page and
 *  a withhold cannot disagree about which rows are one thing. A command's key is
 *  `command_id` alone rather than `activityKey`'s `command` arm, because FR-008
 *  forbids withholding less than the `command_id` pairing the removed
 *  do_not_export table had (#992, slice D7b) and that arm also needs `engagementId`,
 *  `sessionId`, `data.shell` and `data.terminalId`; a `command_output` row that
 *  lacks one of them would fall out of its own command. Rows that share the
 *  arm's pair key always share a `command_id`, so `command_id` alone is the
 *  smallest key that satisfies both. The rows of the interactive session a
 *  command opened are that command's output (R10, FR-022 item 3) and belong to
 *  its operation: a withhold on the command reaches them, and one on any of
 *  them reaches the command (owner ruling 56, docs/records/2026-12-10; until
 *  then `ssh host` marked "not delivered" kept back two rows and delivered
 *  everything typed and printed in the session). `activityKey` does not group
 *  them, so here the Activity page shows several rows for what a withhold
 *  treats as one. A session row with no `command_id` — the built-in
 *  terminal's recording — is a row of its own.
 *  Everything else is its own operation: the
 *  `message` arm is not applied (two messages of one transcript are two
 *  operations), and `tcp_*`, `dns_*`, `http_request_dropped` and a row missing
 *  the identity its pairing needs are each a row of their own (D32, rejected
 *  option (c); spec US3 scenario 10). */
export function operationKey(event: Source): string {
  const key = activityKey(event)
  // The arm is read off activityKey's own answer rather than asked again: an
  // `http` or `tool` arm already IS the operation's identity.
  const arm = (JSON.parse(key) as unknown[])[1]
  if (arm === 'http' || arm === 'tool') return key
  // A command is a shell row of SHELL or SESSION that carries an id, whether or
  // not activityKey could pair it: a `command_output` row with no `terminalId`
  // gets the `event` arm, and it is still that command's output.
  const commandId = event.data.command_id, sub = String(event.data.subtype ?? '')
  if (event.agentType === 'shell' && (SHELL.has(sub) || SESSION.has(sub)) && typeof commandId === 'string' && commandId) {
    return JSON.stringify(['op1', 'command', commandId])
  }
  return JSON.stringify(['op1', 'row', event.id])
}

/** activityKey's `http` arm in SQL over the row alias `a`: `eligible` holds
 *  for exactly the rows activityKey gives an `http` key, and `key` is equal
 *  for two of them exactly when their activityKey is. Search's exchange unit
 *  (event-queries.ts) reads it, so search and the Activity page cannot
 *  disagree about which rows are one exchange; test/search-exchange-unit.test.ts
 *  pins the two together. `params` bind the `?` of `eligible`, in order.
 *  The unary `+` keeps the planner off the agent_type index: a search reaches
 *  these rows through the rows that hold a term, and reading every scanner
 *  row by that index would be a read of nearly the whole logged tier. */
export function httpExchangeSql(a: string): { eligible: string; key: string; params: unknown[] } {
  return {
    eligible: `(+${a}.agent_type = ? AND EXISTS (SELECT 1 FROM json_each(?) WHERE value = ${a}.subtype)
      AND ${a}.engagement_id <> '' AND ${a}.session_id <> ''
      AND json_type(${a}.data,'$.flow_id') = 'text' AND json_extract(${a}.data,'$.flow_id') <> '')`,
    key: `json_array(${a}.engagement_id, ${a}.session_id,
      CASE WHEN json_type(${a}.data,'$.source') = 'text' THEN json_extract(${a}.data,'$.source') ELSE '' END,
      json_extract(${a}.data,'$.flow_id'))`,
    params: [HTTP_AGENT, JSON.stringify([...HTTP])]
  }
}

/** A scope verdict ChainEmitter or a recompute wrote, at any distance.
 *  `delivery/state.ts` reads it too: a recompute writes its verdicts with the
 *  `in-process` producer, so the producer alone does not make a row derived. */
export function isScopeVerdict(event: Pick<RedLogEvent, 'agentType' | 'data'>): boolean {
  return event.agentType === 'system' && event.data.subtype === SCOPE_VIOLATION_SUBTYPE
}

/** The row a clean scope verdict judged, when this row is one (decision
 *  2026-11-15 §2). Such a verdict is a source event of that row's Activity
 *  instead of an Activity of its own — but only when the cited row is in the
 *  same project and dataset and is not itself one of these; the caller checks
 *  that. Every other verdict (excluded, adjacent, unrelated, scope_cleared, a
 *  recompute's rows, which are never in_scope) answers null and keeps its own
 *  Activity. A pure function of the row; `activityKey` does not consult it. */
export function attachedCauseId(event: Pick<RedLogEvent, 'agentType' | 'data'>): string | null {
  if (!isScopeVerdict(event) || event.data.distance !== 'in_scope') return null
  const causes = event.data._causes
  return Array.isArray(causes) && typeof causes[0] === 'string' ? causes[0] : null
}

/** `attachedCauseId` over a row of `events` / `events_logged`: the cited id,
 *  or NULL. Plain SQL, not a function call back into JavaScript, so the
 *  projection pays no UDF call per row for it. The outer CASE keeps
 *  `json_extract` off every row that is not a scope verdict.
 *  test/kinds/attached-cause-consistency.test.ts holds the two to one answer. */
export const ATTACHED_CAUSE_SQL = `(CASE WHEN agent_type='system' AND subtype='${SCOPE_VIOLATION_SUBTYPE}' THEN
  CASE WHEN json_extract(data,'$.distance')='in_scope' AND json_type(data,'$._causes[0]')='text' THEN json_extract(data,'$._causes[0]') END END)`

export function activityId(key: string): string {
  return 'act1:' + createHash('sha256').update(key, 'utf8').digest('hex')
}

const TOOL_ACTIONS: Record<string, Record<string, ToolAction>> = {
  'claude-code': {
    Bash: 'execute', Read: 'file-read', Write: 'file-write', Edit: 'file-write', MultiEdit: 'file-write',
    Grep: 'search', Glob: 'search', WebFetch: 'browse', WebSearch: 'browse'
  },
  codex: {
    shell: 'execute', shell_command: 'execute', exec_command: 'execute', 'functions.exec_command': 'execute',
    write_stdin: 'execute', 'functions.write_stdin': 'execute',
    apply_patch: 'file-write', 'functions.apply_patch': 'file-write',
    view_image: 'file-read', 'functions.view_image': 'file-read', 'web.run': 'browse'
  }
}

/** Exact provider schema names only: a custom tool named "ReadBashSecret"
 * must never be inferred to have executed a shell or saved a file. */
export function activityClassification(event: Pick<RedLogEvent, 'agentType' | 'data'>): {
  action: ActivityAction; toolAction: ToolAction; provider: string | null; sourceSession: string | null
} {
  const d = event.data
  const provider = event.agentType === 'agent' && typeof d.agent === 'string' ? d.agent : null
  const sourceSession = typeof (provider ? d.session_id : d.terminalId) === 'string' ? String(provider ? d.session_id : d.terminalId) : null
  const toolAction = provider && TOOLS.has(String(d.subtype)) && typeof d.tool_name === 'string'
    ? TOOL_ACTIONS[provider]?.[d.tool_name] ?? 'unknown' : 'unknown'
  const action: ActivityAction = event.agentType === 'agent' ? toolAction === 'execute' ? 'command' : 'conversation'
    : event.agentType === 'shell' ? 'command'
      // Agent types that some writer produces. `connection`, `artifact`, `file`,
      // `alert` and `scope_violation` were listed here as agent types and never
      // written (report 10, A.5); the external API refuses all five. A scope
      // violation is written as agent_type `system`, subtype `scope_violation`,
      // and is the one row that belongs to `security`. In-scope verdicts are
      // written under the same subtype as an adherence tally (ChainEmitter,
      // alert/surface.ts; a recompute never writes one); they are not
      // violations and stay `system`.
      : isScopeVerdict(event) && d.distance !== 'in_scope' ? 'security'
      : ['scanner', 'dns', 'browser', 'pcap'].includes(event.agentType) ? 'network'
        : ['screenshot', 'marker', 'loot'].includes(event.agentType) ? 'evidence'
          : ['system', 'process', 'cleanup'].includes(event.agentType) ? 'system' : 'other'
  return { action, toolAction, provider, sourceSession }
}
