import type { IntervalDef, StateDef } from './types'

// Spec 072 D6. Pairing is owned by the projection which consumes these declarations.
export const INTERVALS: readonly IntervalDef[] = [
  {
    id: 'command', role: 'action', start: ['shell:command_start'], end: ['shell:command_end'],
    members: ['shell:command_output'], supersededBy: ['shell:command_boundary'], groupSupersededBy: ['shell:session_end'],
    key: 'command-id', fallbackKey: 'terminal-pid-command', open: 'not-seen-ended'
  },
  {
    id: 'agent-tool', role: 'action', start: ['agent:tool_call'], end: ['agent:tool_result', 'agent:tool_interrupted'],
    groupSupersededBy: ['agent:session_end'], key: 'tool-pair', open: 'not-seen-ended'
  },
  {
    id: 'terminal-session', role: 'state', start: ['shell:session_start'], end: ['shell:session_end'],
    members: ['shell:session_output'], key: 'terminal', open: 'not-seen-ended'
  },
  {
    id: 'ai-session', role: 'state', start: ['agent:transcript_capture_started'], end: ['agent:session_end'],
    members: ['agent:*'], key: 'agent-session', open: 'not-seen-ended'
  },
  {
    id: 'http-flow', role: 'effect', start: ['scanner:http_request_start'],
    end: ['scanner:http_response', 'scanner:http_error', 'scanner:http_request_dropped'],
    members: ['scanner:http_response_chunk', 'scanner:ws_message', 'scanner:websocket_end', 'scanner:tcp_message', 'scanner:tcp_end'],
    key: 'flow-id', open: 'not-seen-ended'
  },
  {
    id: 'connection', role: 'effect', start: ['scanner:connection'], end: ['scanner:connection_end'],
    key: 'socket', open: 'not-seen-ended'
  },
  {
    id: 'process', role: 'effect', start: ['process:process_spawn'], end: ['process:process_exit'],
    key: 'pid', open: 'not-seen-ended'
  },
  {
    id: 'recording-paused', role: 'state', start: ['system:recording_paused'], end: ['system:recording_resumed'],
    valueField: 'source', key: 'global', open: 'not-seen-ended'
  },
  {
    id: 'terminal-paused', role: 'state', start: ['shell:capture_stopped'], end: ['shell:capture_resumed'],
    valueField: 'reason', key: 'terminal', open: 'not-seen-ended'
  },
  {
    id: 'project-open', role: 'state', start: ['system:session_start'], end: ['system:project_closed'],
    groupSupersededBy: ['system:session_start'], key: 'global', open: 'unknown-before'
  },
  {
    id: 'pivot', role: 'state', start: ['pivot:tunnel_start', 'pivot:socks_up', 'pivot:port_forward', 'pivot:route_add',
      'pivot:agent_connect', 'pivot:proxied', 'pivot:interactive'], end: ['pivot:closed'],
    key: 'pivot-route', open: 'detected-at'
  },
  {
    id: 'c2-pivot', role: 'state', start: ['scanner:c2_pivot'], end: ['scanner:c2_pivot'],
    startWhen: { field: 'state', equals: 'open' }, endWhen: { field: 'state', equals: 'closed' },
    key: 'c2-route', open: 'detected-at'
  },
  {
    // A source that could not record (docs/domain/SPEC-capture-source-lifecycle.md
    // "Not recording is recorded"). A second down while one is open closes the
    // first as superseded: the writer missed its recovery, so its end is unknown.
    id: 'source-down', role: 'state', start: ['system:capture_source_down'], end: ['system:capture_source_up'],
    groupSupersededBy: ['system:capture_source_down'], valueField: 'reason', key: 'source', open: 'not-seen-ended'
  },
  {
    id: 'capture-gap', role: null, start: ['scanner:capture_gap', 'system:capture_gap'], end: [],
    key: 'data-range', open: null
  }
]

export const STATES: readonly StateDef[] = [
  { id: 'active-target', transitions: ['system:active_target_changed'], valueField: 'active_target', groupBy: 'global' },
  { id: 'ip', transitions: ['system:ip_verdict'], valueField: 'ip_verdict_kind', groupBy: 'global' },
  { id: 'proxy', transitions: ['system:http_proxy_started', 'system:http_proxy_stopped', 'system:http_proxy_failed'], valueField: 'state', groupBy: 'global' },
  {
    id: 'opsec', transitions: ['system:opsec_state_changed', 'system:opsec_airgap'], valueField: 'current',
    valueFieldByKind: { 'system:opsec_airgap': 'enabled' }, groupBy: 'global'
  }
]
