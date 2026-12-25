// Which events an outside tool may post to POST /api/events. Pure, so the rule
// is testable without binding a port.

import type { SourceClass } from './credentials'
import { RESERVED_DATA_KEYS } from './ingest/stamp'
import { exactKind, KINDS } from './kinds/registry'
import { kindTagOf } from './kinds/tag'
import type { KindTag } from './kinds/types'

/** Types an outside tool may report. The ones deliberately absent are
 *  derived — `system`, `pivot`, `cleanup`, `loot`, `scope_violation` are
 *  written by RedLog's own analysis, and letting a caller forge them
 *  means forging RedLog's conclusions about the engagement.
 *
 *  `terminal` is here because it is the type in redlog-cli's own help
 *  text (`redlog-cli log terminal --data ...`). Leaving it out 403'd the
 *  documented path; e2e/cli-smoke.spec.ts caught it. */
const EXTERNAL_ALLOWED_AGENT_TYPES: ReadonlySet<string> = new Set([
  'scanner', 'shell', 'terminal', 'dns', 'external', 'agent', 'marker',
  'process', 'credential_use', 'file_transfer', 'screenshot',
  'browser', 'http_navigation',
  // v0.15: out-of-process pcap producer (hooks/pcap-agent.py) — connection
  // attempts / SYN scans / non-proxied flow metadata the app-layer proxy
  // and the established-only connection monitor can't see.
  'pcap'
])

const PRODUCER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** The one `system` event an outside producer may post: a liveness beat that
 *  capture-health reads (`system.producer_heartbeat`, keyed on `producer`).
 *  Exactly these two fields — anything else under `system` is RedLog's own
 *  audit row and stays refused. The receiver-owned keys are not counted:
 *  ingest() takes them out before anything reads `data` (Spec 071 FR-090), so
 *  the policy judges the row as it will be stored. */
function isProducerHeartbeat(data: unknown): boolean {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return false
  const d = data as Record<string, unknown>
  const keys = Object.keys(d).filter((k) => !(RESERVED_DATA_KEYS as readonly string[]).includes(k))
  return keys.length === 2
    && d.subtype === 'producer_heartbeat'
    && typeof d.producer === 'string'
    && PRODUCER_ID_RE.test(d.producer)
}

export function isExternalEventAllowed(agentType: string, data: unknown): boolean {
  if (EXTERNAL_ALLOWED_AGENT_TYPES.has(agentType)) return true
  return agentType === 'system' && isProducerHeartbeat(data)
}

/** Who is writing, as far as the receiver can tell before Spec 071's
 *  credentials exist (FR-071 names the classes that come with them).
 *
 *  - `legacy`: the bearer of today's per-project token on POST /api/events.
 *    What it may write is `isExternalEventAllowed` plus the API's own refusal
 *    of a marker amendment; the API answers those with two different 403s, so
 *    it keeps its two checks and this table records that they are one policy.
 *  - `legacy-handoff`: a file in ~/.redlog/pending. It carries no credential at
 *    all — any process running as the operator can put one there — so it gets
 *    the narrowest scope: no `system` of any kind (not even the heartbeat, which
 *    no spooling producer sends), no derived kind, and no `marker` (FR-065: a
 *    marker only from a credential whose scope names it). */
export type ProducerClass = 'legacy' | 'legacy-handoff'

const KIND_POLICY: Readonly<Record<ProducerClass, (agentType: string, data: unknown) => boolean>> = {
  legacy: (agentType, data) => isExternalEventAllowed(agentType, data)
    && !(agentType === 'marker' && (data as Record<string, unknown> | null)?.subtype === 'amended'),
  'legacy-handoff': (agentType) => agentType !== 'marker' && EXTERNAL_ALLOWED_AGENT_TYPES.has(agentType)
}

/** May `producer` write an event of this kind? Every door that is not RedLog's
 *  own asks this; the spool drain is the one that did not (Spec 071 T010). */
export function isKindAllowed(producer: ProducerClass, agentType: string, data: unknown): boolean {
  return KIND_POLICY[producer](agentType, data)
}

/** Why a write of this kind is refused on an API route, or null when it may be
 *  written (Spec 071 FR-070 `append`, limited to kinds; FR-065).
 *
 *  - The operator's token writes what `legacy` may: `isExternalEventAllowed`,
 *    and never a marker amendment. The two refusals keep the two answers the
 *    event route has always given (`type`, `amendment`).
 *  - A source credential writes, on top of that, only kinds whose registry
 *    `writers` name its class (a plugin: the kinds its manifest `emits`), and
 *    the liveness beat every source may send (`scope` otherwise). */
export function appendRefusal(
  writer: { class: 'operator' } | { class: SourceClass; producer: string; kinds: readonly string[] | null },
  agentType: string,
  data: Record<string, unknown>
): 'type' | 'amendment' | 'scope' | null {
  if (!isExternalEventAllowed(agentType, data)) return 'type'
  if (agentType === 'marker' && data.subtype === 'amended') return 'amendment'
  if (writer.class === 'operator' || writer.class === 'legacy') return null
  // Past the check above, a type outside the list is the heartbeat, the one
  // `system` row an outside producer may post: a source
  // beats for itself only (heartbeatName).
  if (!EXTERNAL_ALLOWED_AGENT_TYPES.has(agentType)) return data.producer === heartbeatName(writer.producer) ? null : 'scope'
  return mayWriteKind(writer, kindTagOf(agentType, data), agentType) ? null : 'scope'
}

/** The name a source's heartbeat carries: its class (`shell`), a plugin's id
 *  (`c2` for `plugin:c2`, what pcap-capture already sends), or `remote-<name>`
 *  for a remote host, so a remote name cannot pass for a plugin. */
function heartbeatName(producer: string): string {
  const colon = producer.indexOf(':')
  if (colon < 0) return producer
  return producer.startsWith('remote:') ? `remote-${producer.slice(colon + 1)}` : producer.slice(colon + 1)
}

const CORE_AGENT_TYPES: ReadonlySet<string> = new Set(KINDS.map((k) => k.id.slice(0, k.id.indexOf(':'))))

/** May this source class write a row of this kind? The kind registry's
 *  `writers` decide; a plugin's credential carries its own list. */
export function mayWriteKind(writer: { class: SourceClass; kinds: readonly string[] | null }, tag: KindTag, agentType: string): boolean {
  if (writer.class === 'legacy') return true
  const def = exactKind(tag) ?? exactKind(`${agentType}:*`)
  if (writer.class === 'plugin') {
    // Its manifest's `emits`, and of the core kinds only those the registry
    // lets a plugin write: `emits` cannot claim a shell command, a derived
    // row or an artifact copy.
    // A subtype the registry does not list is the plugin's own only under an
    // agent type the core does not use: `shell:x` is still a shell row.
    const emitted = !!writer.kinds && (writer.kinds.includes(tag) || writer.kinds.includes(`${agentType}:*`))
    if (!emitted) return false
    if (def) return (def.writers as readonly string[]).includes('plugin')
    return !CORE_AGENT_TYPES.has(agentType)
  }
  return !!def && (def.writers as readonly string[]).includes(writer.class)
}
