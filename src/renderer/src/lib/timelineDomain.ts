// Pure domain constants and utility functions for the Timeline panel.
// Pulled out of Timeline.tsx so they are testable in isolation and
// reusable by other modules (e.g. eventTitle, first-run strip).
// No React dependency — everything here is a type, a constant, or a
// referentially transparent function. The time labels are the one
// exception: they print in the display zone, which `lib/time` holds.

import { SCOPE_VIOLATION_SUBTYPE } from '../../../core/scope-vocabulary'
import { formatTime, formatDate, formatDateTime } from './time'
import { compareEventOrder } from '../../../core/event-order'
import { commandOutputState } from '../../../core/content-contract'
import { exitSignalHint, isFailedExit } from './commandStatus'
import type { BandId, LaneId } from '../../../core/kinds/types'
import type { RedLogEvent } from '../../../core/db/events'

export type { BandId, LaneId } from '../../../core/kinds/types'

// ── Lane / band topology ────────────────────────────────────────────
// v0.6.92 W-project: added `browser` (CDP console) between scanner and dns,
// and `process` (spawn/exit) between scope and system so it doesn't dilute
// the top attack-narrative lanes.
export const LANES = ['shell', 'agent', 'http_navigation', 'scanner', 'browser', 'dns', 'pivot', 'screenshot', 'file_transfer', 'credential_use', 'c2_checkin', 'marker', 'loot', 'cleanup', 'scope', 'process', 'system'] as const satisfies readonly LaneId[]

// Capture-group bands (docs/design/DESIGN-core-and-capture.md §6). Eighteen lanes is
// past reliable scanning; most engagements touch three or four. The bands are
// the same grouping the capture-readiness model uses (commands / traffic /
// artifacts) plus a signals band for the derived/alert lanes — so the timeline
// and the readiness card describe capture the same way. A band collapses to a
// single row whose dots keep their per-lane colour (so what happened is still
// legible), and expands to its member lanes. Every lane belongs to exactly one
// band; the order here is the row order.
export const BANDS: ReadonlyArray<{ id: BandId; lanes: readonly LaneId[] }> = [
  { id: 'commands', lanes: ['shell', 'agent', 'process'] },
  { id: 'traffic', lanes: ['http_navigation', 'scanner', 'browser', 'dns', 'pivot', 'c2_checkin'] },
  { id: 'artifacts', lanes: ['screenshot', 'file_transfer', 'loot'] },
  { id: 'signals', lanes: ['marker', 'scope', 'credential_use', 'cleanup', 'system'] }
]
export const BAND_OF: Record<LaneId, BandId> = Object.fromEntries(
  BANDS.flatMap((b) => b.lanes.map((l) => [l, b.id]))
) as Record<LaneId, BandId>

// v0.14.4 (UIUX-STANDARD §1): hue is now reserved for status
// (safe / unknown / danger); lanes separate by label and vertical position,
// which is what an operator actually reads them by. Every lane is `lane`
// (#6e6e78) and the palette is a function, not a table.
const LANE_COLOR = '#6e6e78'
export const LANE_COLORS: Record<LaneId, string> = Object.fromEntries(
  LANES.map((id) => [id, LANE_COLOR])
) as Record<LaneId, string>

/** A counted badge: the number of events under one mark. The number is text,
 *  so it has the text rules: 13px (§2), and 4.5:1 against what it sits on
 *  (§5). On the lane colour it could not have them: #6e6e78 gives the darkest
 *  possible text 4.1:1, and the number was 11px at 3.5:1. The badge is the
 *  `muted` grey, one step lighter than a lone dot, and the number is the page
 *  background colour on it: 6.0:1. Still no hue, which is kept for state. */
export const COUNT_BADGE = { fill: '#91919c', text: '#121214', fontPx: 13 } as const

// The Timeline composes these into strings with a hex alpha appended
// (`${colour}40`), so they stay hex here — this module is where the
// Timeline's inline colours live (test/design-palette.test.ts allows it).
/** Session band labels: a paused stretch in the warning colour (amber-400 in
 *  styles/index.css; a pause is a gap in the record, not a view setting), a
 *  session in indigo. */
export const SESSION_BAND_LABEL_COLOR = { paused: '#d4ac5a', session: '#a5b4fc' } as const

// ── Types ────────────────────────────────────────────────────────────

export interface PluginEventType {
  agentType: string
  label: string
  lane?: string
  color?: string
  icon?: string
  pluginId: string
}

/** v0.9.6 (T3): what the track should say about a shell command's output.
 *  `fail` outlines the dot when the command exited non-zero; `io` decides
 *  the small notch on its lower-right. */
export type IoMark = 'recorded' | 'uncaptured' | null

export type DotShape = 'circle' | 'diamond' | 'ring'

// v0.6.89.5: chain-integrity + evidence-integrity badges.
export interface EventBadge {
  icon: string
  /** A literal reason, for the twenty badges that predate localisation. */
  reason?: string
  /** An i18n key, for new badges. Rendered through `t` at the two call sites. */
  reasonKey?: string
  key: string
}

export const IO_MARK_COLOR: Record<Exclude<IoMark, null>, string> = {
  recorded: '#e5e5e5',
  uncaptured: '#f59e0b'
}

// ── Pure functions ───────────────────────────────────────────────────

// v0.6.87 C1: markers created by right-clicking Timeline background carry
// a `data.atTimestamp` that overrides their chain wall-clock for rendering
// purposes only. This keeps the chain honest (the row's `timestamp` still
// records when it was actually created) while letting the marker appear on
// the Timeline where the operator meant to drop it. Non-marker events
// always render at their true timestamp.
export function displayTs(e: RedLogEvent): number {
  const at = e.data?.atTimestamp
  if (e.agentType === 'marker' && typeof at === 'number' && at > 0) return at
  return e.timestamp
}

/** v0.9.2 U1: pick the first string-valued arg from a tool_call input for
 *  the lane one-liner. Falls back to key list when the values are all
 *  objects/arrays. Cap prevents a giant path from dominating the row. */
export function firstStringArg(input: Record<string, unknown>, cap: number): string {
  // Priority order matches the built-in tool-command picker in tailer-host
  // so what the row shows lines up with what the sensitive-path masking
  // sees ("Bash: rm -rf /" reads the same on both sides).
  for (const k of ['command', 'file_path', 'path', 'url', 'query', 'pattern']) {
    const v = input[k]
    if (typeof v === 'string' && v) {
      const s = v.replace(/\s+/g, ' ').trim()
      return s.length > cap ? s.slice(0, cap) + '…' : s
    }
  }
  const keys = Object.keys(input)
  return keys.length ? `{${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''}}` : ''
}

/** The i18n key of each lane's name — shared by the Timeline's lane labels and
 *  the filter bar's type picker, so both say "HTTP", not `http_navigation`. */
export const LANE_LABEL_KEYS: Record<LaneId, string> = {
  shell: 'timeline.shell',
  agent: 'timeline.agent',
  http_navigation: 'timeline.http',
  scanner: 'timeline.scanner',
  browser: 'timeline.browser',
  dns: 'timeline.dns',
  pivot: 'timeline.pivot',
  screenshot: 'timeline.screenshot',
  file_transfer: 'timeline.files',
  credential_use: 'timeline.credentialUse',
  c2_checkin: 'timeline.c2Checkin',
  marker: 'timeline.markers',
  loot: 'timeline.loot',
  cleanup: 'timeline.cleanup',
  scope: 'timeline.scope',
  process: 'timeline.process',
  system: 'timeline.system'
}

/** What an operator calls an event type. A type with no lane of its own (a
 *  plugin's) keeps its stored name — there is nothing better to show. */
export function agentTypeLabel(agentType: string, t: (key: string) => string): string {
  return (LANES as readonly string[]).includes(agentType) ? t(LANE_LABEL_KEYS[agentType as LaneId]) : agentType
}

export function toLane(agentType: string, subtype?: string, pluginTypes?: PluginEventType[]): LaneId {
  // Scope violations are stored under agent_type='system' for historical reasons
  // (historical: a since-removed webhook filter watched 'system'). Route them into their own
  // lane at render time so they don't drown in the system-lane housekeeping.
  if (agentType === 'system' && (subtype === SCOPE_VIOLATION_SUBTYPE || subtype === 'scope_recomputed' || subtype === 'scope_cleared')) return 'scope'
  // The C2 tailers write `scanner.c2_*` (plugins/c2-tailers/parse.js); the C2
  // lane was named for an older `c2_checkin` type that only old projects hold.
  if (agentType === 'scanner' && subtype?.startsWith('c2_')) return 'c2_checkin'
  // hooks/pcap-agent.py writes `pcap.*`: network observations, not RedLog's own
  // housekeeping, so the network lane rather than the system one.
  if (agentType === 'pcap') return 'scanner'
  if (LANES.includes(agentType as LaneId)) return agentType as LaneId
  // Plugin-registered event type maps into whichever built-in lane the plugin
  // declared (its `lane` field). Falls back to `system` when the plugin didn't
  // supply one or the declared lane isn't valid.
  const pluginDef = pluginTypes?.find((p) => p.agentType === agentType)
  if (pluginDef?.lane && LANES.includes(pluginDef.lane as LaneId)) return pluginDef.lane as LaneId
  return 'system'
}

// The display order the queries page in (core/event-order), so a page merged
// into the store and a live row inserted into it land where a fresh read would
// put them.
export const eventCompare: (a: RedLogEvent, b: RedLogEvent) => number = compareEventOrder

// v0.6.95 P1-12: keep the events array sorted incrementally rather than
// re-sorting on every batch. Full sort of 100k events is O(n log n) ~ 1.7M
// compares per flush — at 200 evt/s that's a heap-thrash. Since events almost
// always arrive in `created_at` order, the common case is "append to end",
// which we detect with a cheap last-element check and skip the search entirely.
export function binarySearchInsert(sorted: RedLogEvent[], evt: RedLogEvent): void {
  const n = sorted.length
  if (n === 0) { sorted.push(evt); return }
  if (eventCompare(evt, sorted[n - 1]) >= 0) { sorted.push(evt); return }
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (eventCompare(sorted[mid], evt) < 0) lo = mid + 1
    else hi = mid
  }
  sorted.splice(lo, 0, evt)
}

/** v0.11.4 (AUDIT V6): time-only ticks are ambiguous across midnight. Prefix
 *  the date on the first tick and on any tick that starts a new day. The day
 *  is the display zone's, as the time is (spec 038). */
export function axisLabel(ts: number, i: number, ticks: number[], span: number): string {
  if (span < 24 * 3600_000) return formatTime(ts)
  if (i > 0 && formatDate(ticks[i - 1]) === formatDate(ts)) return formatTime(ts)
  return formatDateTime(ts, { year: false })
}

export function ioMark(e: RedLogEvent): { io: IoMark; fail: boolean } {
  if (e.agentType !== 'shell' || e.data?.subtype !== 'command_end') return { io: null, fail: false }
  // 129–159 is the shell's 128 + N, not a failure (lib/commandStatus). The
  // recorded value goes in as it is: `isFailedExit` answers for a number and
  // for nothing else, so a row whose `exit_code` is not one is not a failure
  // here either — the same answer every other surface gives it.
  const fail = isFailedExit(e.data?.exit_code)
  // The reader's answer, so the notch and the detail never disagree: no notch
  // only for a command the producer says printed nothing.
  const state = commandOutputState(e.data as Record<string, unknown>)
  return { io: state === 'empty' ? null : state === 'inline' || state === 'saved' || state === 'recorded' ? 'recorded' : 'uncaptured', fail }
}

/** v0.11.4 (AUDIT V3): severity and scope violations were invisible on the
 *  track. Encoded as SHAPE rather than more colour. */
export function dotShape(e: RedLogEvent, effectiveSeverity?: string): { shape: DotShape; scale: number } {
  const sub = e.data?.subtype as string | undefined
  // An in-scope hit is an adherence tally stored under the same subtype; only
  // a real violation earns the diamond.
  if (e.agentType === 'system' && sub === SCOPE_VIOLATION_SUBTYPE && e.data?.distance !== 'in_scope') return { shape: 'diamond', scale: 1.25 }
  if (e.agentType === 'marker') {
    if (sub === 'amended') return { shape: 'circle', scale: 1 }
    const sev = String(effectiveSeverity ?? e.data?.severity ?? 'info')
    if (sev === 'critical') return { shape: 'ring', scale: 1.5 }
    if (sev === 'important') return { shape: 'circle', scale: 1.25 }
  }
  return { shape: 'circle', scale: 1 }
}

export function shapeTitle(e: RedLogEvent, t: (k: string) => string, effectiveSeverity?: string): string {
  const sub = e.data?.subtype as string | undefined
  if (e.agentType === 'system' && sub === SCOPE_VIOLATION_SUBTYPE && e.data?.distance !== 'in_scope') return ` · ${t('timeline.shape.scopeObservation')}`
  if (e.agentType === 'marker') {
    if (sub === 'amended') return ''
    const sev = String(effectiveSeverity ?? e.data?.severity ?? 'info')
    if (sev === 'critical' || sev === 'important') return ` · ${t(`marker.severity.${sev}`)}`
  }
  return ''
}

export function ioTitle(m: { io: IoMark; fail: boolean }, t: (k: string) => string): string {
  const parts: string[] = []
  if (m.fail) parts.push(t('timeline.io.failed'))
  if (m.io === 'recorded') parts.push(t('timeline.io.recorded'))
  else if (m.io === 'uncaptured') parts.push(t('timeline.io.uncaptured'))
  return parts.length ? ` · ${parts.join(' · ')}` : ''
}

/** The signal-range hint for an event's title, with its separator; '' when the
 * event records no signal-range `exit_code` from a shell RedLog knows. It reads
 * the fields, not the kind: only a command's end row carries `exit_code`. */
export function exitHintTitle(e: RedLogEvent, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const hint = exitSignalHint(e.data?.exit_code, t, e.data?.shell)
  return hint ? ` · ${hint}` : ''
}

export function computeBadges(
  evt: RedLogEvent,
  brokenAtId?: string | null,
  clearedObservations?: ReadonlySet<string>,
  supersededObservations?: ReadonlySet<string>
): EventBadge[] {
  const b: EventBadge[] = []
  const d = (evt.data as Record<string, unknown> | undefined) ?? {}
  const sub = d.subtype as string | undefined
  const clockAnomaly = d._clock_anomaly as { reason?: string } | undefined
  if (clockAnomaly) {
    b.push({ icon: '⚠', reason: clockAnomaly.reason || 'clock anomaly detected at insert time', key: 'clock' })
  }
  if (d.recovered === true) {
    b.push({ icon: '🔄', reason: 'recovered from orphaned session', key: 'recovered' })
  }
  // The receiver's stamp says which door a row came in by; a producer's own
  // data cannot give itself this badge.
  const door = (d._ingest as { door?: unknown } | undefined)?.door
  if (door === 'legacy-handoff' || door === 'handoff') {
    b.push({ icon: '📮', reason: 'recovered from the handoff spool', key: 'spool' })
  }
  if (evt.agentType === 'system' && (sub === 'screenshot_deleted' || sub === 'cast_pruned' || sub === 'screenshot_pruned' || sub === 'cast_evicted' || sub === 'screenshot_evicted')) {
    b.push({ icon: '🗑️', reason: `evidence removed (${sub})`, key: 'evidence' })
  }
  if (evt.agentType === 'system' && sub === 'anchor_failed') {
    b.push({ icon: '⚓✗', reason: 'OTS anchor failed', key: 'anchor' })
  }
  if (evt.agentType === 'system' && sub === 'chain_sample_broken') {
    b.push({ icon: '⛓️‍💥', reason: 'the record does not join up here — something may be missing', key: 'sample-broken' })
  }
  if (brokenAtId && evt.id === brokenAtId) {
    b.push({ icon: '⛓️‍💥', reason: 'full-chain verify broke here', key: 'verify-broken' })
  }
  if (evt.agentType === 'agent' && d.is_sidechain === true) {
    b.push({ icon: '↪', reason: 'subagent (Task tool) turn — separate reasoning thread', key: 'sidechain' })
  }
  if (evt.agentType === 'system' && sub === SCOPE_VIOLATION_SUBTYPE && d.judged === 'retroactive') {
    b.push({ icon: '⟲', reasonKey: 'timeline.badge.retroactive', key: 'retro' })
  }
  if (evt.agentType === 'system' && sub === SCOPE_VIOLATION_SUBTYPE
      && (clearedObservations?.has(evt.id) || supersededObservations?.has(evt.id))) {
    b.push({ icon: '✓', reasonKey: 'timeline.badge.cleared', key: 'cleared' })
  }
  return b
}

/** v0.7.7 U2: horizontal indent for subagent turns on the Timeline. */
export function subagentIndentPx(evt: RedLogEvent): number {
  const d = (evt.data as Record<string, unknown> | undefined) ?? {}
  return evt.agentType === 'agent' && d.is_sidechain === true ? 12 : 0
}
