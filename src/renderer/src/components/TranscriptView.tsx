import { streamedCommandId, mergedOutput, capturedContentIsPartial, commandOutputState, responseBodyState, type CommandOutputState } from '../../../core/content-contract'
import { SCROLL_GUTTER } from '../lib/pageLayout'
import { commandReaderProps, OUTPUT_NOTE_KEY } from '../lib/commandOutputNote'

/** Output notes whose wording is shared with the Timeline, not transcript-only. */
const SHARED_OUTPUT_NOTES: ReadonlySet<string | undefined> = new Set(['empty', 'redirected', 'interactive', 'incomplete', 'unknown'])
import { operationPairKey } from '../../../core/operation-pair-key'
import { compareEventOrder } from '../../../core/event-order'
import { buildToolPairIndex } from '../lib/toolPairing'
import type { ToolCauseEvidence, ToolCauseKey, ToolPairKey } from '../../../core/db/events'
import { Button, FIELD_FOCUS_RING } from './Button'
import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react'
import { useI18n } from '../i18n/I18nContext'
import { toast } from './Toast'
import { writeClipboard } from '../lib/clipboard'
import { formatTime, formatDateTime, formatLag, formatSize } from '../lib/time'
import { EmptyState } from './EmptyState'
import { UnappliedFilterNotice } from './FilterNotice'
import { parseQuery, type ParseOutcome } from '../../../core/query/contract'
import { QueryReadout } from './QueryReadout'
import { AlignLeft, ArrowUpRight, ChevronDown, ChevronRight, CircleDashed, Copy, ShieldCheck, UserRound, type LucideIcon } from 'lucide-react'
import { useContributeExport } from '../lib/exportScope'
import { SessionMarkdownExport } from './SessionMarkdownExport'
import { toEventFilter, useSharedFilter } from '../lib/FilterContext'
import { narrowsEvents } from '../lib/filterNarrowing'
import { isAgentEvent } from '../lib/timelineEvents'
import { blockToMarkdown } from '../lib/transcriptSnippet'
import { commandStreamText, readCommandStream, type LateOutputSummary } from '../lib/lateOutput'
import { exitSignalHint } from '../lib/commandStatus'
import { toolInputText, toolInputView, type ToolInputField } from '../lib/toolInputView'
import { EventContentReader } from './EventContentReader'
import { agentSourceName } from '../lib/agentSourceName'
import { filterForMode, groupTranscript, orderEntries, TRANSCRIPT_MODES, useTranscriptMode, type BlockSession, type TranscriptEntry } from '../lib/transcriptTurns'
import type { ExportRequest } from '../../../core/export-plan'
import { unlessProjectChanged } from '../../../core/ipc-outcome'

/**
 * v0.11.2 (design note T5): the Timeline read vertically.
 *
 * The Timeline is a forensic view — lanes, clusters, causality, integrity
 * badges. It answers "when did this happen, and what did it cause". It does
 * not answer the question an operator actually asks when writing up an
 * engagement, which is "what did I type and what came back", in order, as
 * prose. Reconstructing that meant clicking dots one at a time.
 *
 * This is the same event store, the same redaction masking and the same
 * filters, laid out as a scrollable narrative: one exchange per block, input
 * above output. Nothing here is a new source of truth — it is a second
 * reading of the rows the chain already holds.
 *
 * Deliberately NOT here: any interpretation. No severity inference from
 * output, no diffing, no assessment. It shows what happened; judging it is
 * downstream work (docs/README.md: "not RedLog's job").
 */

interface Ev {
  engagementId?: string
  sessionId?: string
  id: string
  timestamp: number
  createdAt?: number
  agentType: string
  operatorId: string
  targetId?: string | null
  data?: Record<string, unknown>
  tier?: 'chained' | 'logged'
  rowId?: number
}

function toolPairKey(e: Ev): string | null {
  if (e.agentType !== 'agent') return null
  const d = e.data ?? {}
  if ((d.subtype !== 'tool_call' && d.subtype !== 'tool_result' && d.subtype !== 'tool_interrupted') ||
      typeof d.session_id !== 'string' || typeof d.tool_use_id !== 'string') return null
  return operationPairKey(e)
}

async function completeToolPairs(events: Ev[]): Promise<Ev[]> {
  const seenKinds = new Map<string, Set<unknown>>()
  const keyParts = new Map<string, ToolPairKey>()
  for (const event of events) {
    const key = toolPairKey(event)
    if (!key) continue
    const d = event.data ?? {}
    const kinds = seenKinds.get(key) ?? new Set()
    kinds.add(d.subtype)
    seenKinds.set(key, kinds)
    keyParts.set(key, { sessionId: String(d.session_id), toolUseId: String(d.tool_use_id), provider: String(d.agent), engagementId: event.engagementId!, captureSessionId: event.sessionId! })
  }
  const missing = [...seenKinds]
    .filter(([, kinds]) => !(kinds.has('tool_call') && (kinds.has('tool_result') || kinds.has('tool_interrupted'))))
    .map(([key]) => keyParts.get(key)!)
  if (missing.length === 0) return events
  const counterparts = await window.redlog.events.toolCounterparts(missing) as Ev[]
  const byId = new Map(events.map((event) => [event.id, event]))
  for (const event of counterparts) {
    const key = toolPairKey(event)
    if (key && seenKinds.has(key)) byId.set(event.id, event)
  }
  return [...byId.values()]
}

type Kind = 'shell' | 'agent-turn' | 'agent-tool' | 'http' | 'marker' | 'loot' | 'other'

/** Who is speaking in an agent turn (#15): the person, the model, or the
 *  model's own reasoning, which is folded away until asked for. */
type Turn = 'user' | 'assistant' | 'thinking'
const TURN_OF: Record<string, Turn> = { user_message: 'user', assistant_message: 'assistant', thinking: 'thinking' }
const TURN_LABEL: Record<Turn, string> = {
  user: 'timeline.detail.agentUser',
  assistant: 'timeline.detail.agentAssistant',
  thinking: 'timeline.detail.agentThinking'
}

interface Block {
  id: string
  ts: number
  kind: Kind
  actor: string
  /** what the actor is in this block: a turn's speaker, or the tool it ran */
  label?: string
  turn?: Turn
  /** a tool call's input fields the one-line input did not use */
  fields?: ToolInputField[]
  /** the operator's / agent's side of the exchange */
  input: string
  /** what came back, when we have it */
  output?: string
  outputBytes?: number
  stream?: LateOutputSummary
  inlinePrefix?: string
  /** why there is no output, when there isn't one */
  outputNote?: string
  meta?: string
  /** a finished command's exit code, when known */
  exitCode?: number | null
  /** the shell the command ran in, as recorded; absent when the row has none */
  shell?: string
  /** the agent session an agent row belongs to (#15 grouping) */
  session?: BlockSession
  /** a tool call's id, and the subagent it started (#15 nesting) */
  toolUseId?: string
  spawnedAgentId?: string
  /** #15: who did it, by what RedLog itself captured (see provenanceOf). */
  provenance?: Provenance
  /** the captured rows that name this tool call */
  evidence?: ToolCauseEvidence[]
  /** a captured row's own `agent_cause`: the tool call whose shell ran it */
  causedBy?: string
  events: Ev[]
}

/** An agent row's session, as the row records it. A row without a
 *  `session_id` is not grouped. A subagent row can also name its agent, its
 *  parent session and the tool call that started it. */
function sessionOf(d: Record<string, unknown>): BlockSession | undefined {
  if (typeof d.session_id !== 'string' || !d.session_id) return undefined
  const str = (v: unknown): string | undefined => typeof v === 'string' && v ? v : undefined
  const agentId = str(d.agent_id)
  const parentSessionId = str(d.parent_session_id)
  const parentToolUseId = str(d.parent_tool_use_id)
  return {
    agent: String(d.agent ?? 'agent'), id: d.session_id, subagent: d.is_sidechain === true,
    ...(agentId ? { agentId } : {}), ...(parentSessionId ? { parentSessionId } : {}), ...(parentToolUseId ? { parentToolUseId } : {})
  }
}
const spawnedOf = (d: Record<string, unknown> | undefined): string | undefined =>
  typeof d?.spawned_agent_id === 'string' && d.spawned_agent_id ? d.spawned_agent_id : undefined

/**
 * #15: three answers to "who did this, and does RedLog have its own record of
 * it". A captured shell or HTTP row is the operator's unless it names the AI
 * tool call whose shell ran it (`agent_cause`). An AI tool call is verified
 * when a captured row names it, and reported only when none does: then the
 * transcript is the only record. The link is the identifiers the producer
 * recorded; nothing is matched by time or by command text.
 */
type Provenance = 'operator' | 'verified' | 'reported'
const PROVENANCE: Record<Provenance, { icon: LucideIcon; label: string; tone: string }> = {
  operator: { icon: UserRound, label: 'transcript.provenance.operator', tone: 'text-redlog-text-dim' },
  verified: { icon: ShieldCheck, label: 'transcript.provenance.verified', tone: 'text-redlog-text' },
  reported: { icon: CircleDashed, label: 'transcript.provenance.reported', tone: 'text-redlog-text-faint' }
}

const causeOf = (d: Record<string, unknown> | undefined): string | undefined => {
  const cause = d?.agent_cause as { agent?: unknown; tool_use_id?: unknown } | undefined
  return cause && cause.agent === 'claude-code' && typeof cause.tool_use_id === 'string' && cause.tool_use_id ? cause.tool_use_id : undefined
}

/** The tool calls on the page that a captured row could name: Claude Code's,
 *  under their own session and, for a subagent, the parent's. */
/** The agent a block's rows came from, as its tailer recorded it. */
function agentOf(b: Block): unknown {
  return b.events.find((e) => typeof e.data?.agent === 'string')?.data?.agent
}

/** The Claude Code tool calls on the page, keyed as the lookup asks for them. */
function causeKeys(blocks: Block[]): ToolCauseKey[] {
  const keys: ToolCauseKey[] = []
  for (const b of blocks) {
    if (b.kind !== 'agent-tool' || !b.toolUseId || agentOf(b) !== 'claude-code') continue
    const sessions = new Set<string>()
    for (const e of b.events) for (const s of [e.data?.session_id, e.data?.parent_session_id]) if (typeof s === 'string' && s) sessions.add(s)
    if (sessions.size > 0) keys.push({ toolUseId: b.toolUseId, sessionIds: [...sessions], ts: Math.min(...b.events.map((e) => e.timestamp)) })
  }
  return keys
}

/** How many captured rows on the page name a tool call: a new one is a reason
 *  to ask again, since a command's row can land after its call. */
function causedRows(events: Ev[]): number {
  let n = 0
  for (const e of events) if (causeOf(e.data)) n++
  return n
}

/** The lookup's answer, and which calls it answered for. A call it has not
 *  answered for yet carries no provenance rather than a guessed one. */
type CauseEvidence = { asked: Set<string>; found: Map<string, ToolCauseEvidence[]> }

/** A block's provenance, or none: a conversation turn, a marker and loot are
 *  not executions; an AI tool call waits for the evidence lookup (`null`). */
function provenanceOf(b: Block, evidence: CauseEvidence): Pick<Block, 'provenance' | 'evidence' | 'causedBy'> {
  if (b.kind === 'shell' || b.kind === 'http') {
    const causedBy = b.events.map((e) => causeOf(e.data)).find(Boolean)
    return causedBy ? { provenance: 'verified', causedBy } : { provenance: 'operator' }
  }
  if (b.kind !== 'agent-tool') return {}
  if (agentOf(b) !== 'claude-code' || !b.toolUseId) return { provenance: 'reported' }
  if (!evidence.asked.has(b.toolUseId)) return {}
  const found = evidence.found.get(b.toolUseId)
  return found?.length ? { provenance: 'verified', evidence: oneLinePerRun(found) } : { provenance: 'reported' }
}

/** One evidence line per command run. A run's command_start and command_end
 *  both carry the call's `agent_cause` and the same `command_id`; the last
 *  row of the run says how it ended, so it is the one shown. Rows arrive
 *  oldest first. A row without a run id stands alone. */
function oneLinePerRun(rows: ToolCauseEvidence[]): ToolCauseEvidence[] {
  const last = new Map<string, number>()
  rows.forEach((row, i) => { if (row.commandId) last.set(row.commandId, i) })
  return rows.filter((row, i) => !row.commandId || last.get(row.commandId) === i)
}

/** The hosts a block names: an AI tool call's own (read in the main process
 *  with the tailer's extractor), each captured row's that names it, and a
 *  row's own target. Lowercased, as target identity is compared. */
function targetsOf(b: Block, toolTargets: ReadonlyMap<string, string>): string[] {
  const out = new Set<string>()
  const own = b.kind === 'agent-tool' ? toolTargets.get(b.id) : undefined
  if (own) out.add(own.toLowerCase())
  for (const e of b.events) if (typeof e.targetId === 'string' && e.targetId) out.add(e.targetId.toLowerCase())
  for (const ev of b.evidence ?? []) if (ev.target) out.add(ev.target.toLowerCase())
  return [...out]
}

/** Rendered at once, from the end being read; more on request. A long agent
 *  session holds thousands of steps, and drawing them all stalls every update. */
const RENDER_STEP = 200
/** Live batches are gathered this long before the newest rows are re-read. */
const LIVE_BATCH_MS = 300

function ProvenanceMark({ provenance, t }: { provenance: Provenance; t: (k: string) => string }): JSX.Element {
  const { icon: Icon, label, tone } = PROVENANCE[provenance]
  return (
    <span data-testid="transcript-provenance" data-provenance={provenance} className={`inline-flex items-center gap-1 text-xs shrink-0 ${tone}`}>
      <Icon size={16} strokeWidth={1.5} aria-hidden />{t(label)}
    </span>
  )
}

const MAX_INLINE = 4096
/** How close to the live end still counts as being at it. */
const LIVE_EDGE_PX = 8

const TRANSCRIPT_BUCKETS: Array<{ agentType: string; limit: number }> = [
  { agentType: 'agent', limit: 800 },
  { agentType: 'shell', limit: 400 },
  { agentType: 'scanner', limit: 300 },
  { agentType: 'system', limit: 200 },
  { agentType: 'marker', limit: 100 },
  { agentType: 'loot', limit: 100 },
  { agentType: 'pivot', limit: 100 },
]

/** Which session a bare tool-use condition was resolved within, and which were not. */
interface ToolSessionInfo {
  toolUseId: string
  sessionId: string
  otherSessionIds: string[]
}

interface BucketPageState {
  nextCursor: string | null
  hasMore: boolean
}

interface EventPage extends BucketPageState {
  items: Ev[]
}

/** Union by id, oldest first. Events are append-only, so a known id is never stale. */
function mergeEvents(current: Ev[], incoming: Ev[]): Ev[] {
  const byId = new Map(current.map((event) => [event.id, event]))
  let added = false
  for (const event of incoming) {
    if (byId.has(event.id)) continue
    byId.set(event.id, event)
    added = true
  }
  return added ? [...byId.values()].sort(compareEventOrder) : current
}

const fmtBytes = formatSize

// Theme variables, not hex: the transcript's kinds take their colours from
// the palette like everything else (UI/UX audit F24).
const KIND_COLOR: Record<Kind, string> = {
  shell: 'var(--color-emerald-500)',
  'agent-turn': 'var(--color-lime-400)',
  'agent-tool': 'var(--color-redlog-text-dim)',
  http: 'var(--color-purple-400)',
  marker: 'var(--color-red-400)',
  loot: 'var(--color-orange-400)',
  other: 'var(--color-redlog-muted)'
}

/**
 * Fold the event stream into exchanges.
 *
 * The pairing rules mirror what the Timeline already knows: shell
 * agent tool_call/tool_result share the canonical source-scoped key;
 * command completion stays source-linked; HTTP request/response share flow_id. Where a pair is
 * incomplete — the command is still running, the response never came — the
 * block renders with the half that exists and says so.
 */
function buildBlocks(events: Ev[], names: Record<string, string>, t: (k: string, v?: Record<string, string | number>) => string, late: Record<string, LateOutputSummary> = {}): Block[] {
  const out: Block[] = []
  const pendingTool = new Map<string, Block>()
  const toolPairs = buildToolPairIndex(events)
  const safeToolKey = (event: Ev): string | null => {
    const key = toolPairKey(event)
    return key && !toolPairs.conflicts.has(key) ? key : null
  }
  const pendingHttp = new Map<string, Block>()
  const actorOf = (e: Ev): string => names[e.operatorId] ?? e.operatorId

  for (const e of events) {
    const d = e.data ?? {}
    const sub = String(d.subtype ?? '')

    if (e.agentType === 'shell' && sub === 'session_output') {
      const output = String(d.stdout ?? '')
      out.push({ id: e.id, ts: e.timestamp, kind: 'shell', actor: actorOf(e),
        input: t('transcript.sessionChunk', { terminal: String(d.terminalId ?? ''), seq: String(d.sequence ?? '') }),
        output, outputBytes: output.length, meta: t('transcript.metaPtyMerged'), events: [e] })
      continue
    }

    if (e.agentType === 'shell' && sub === 'command_end') {
      const io = d.io as { len?: number; unbracketed?: boolean } | undefined
      // A background job's later output is part of this command. Nothing is
      // said about it while it is whole; only a still-open or lossy one is.
      const streamId = streamedCommandId(d)
      const lateSum = streamId ? late[streamId] : undefined
      const inlinePrefix = [d.stdout, d.stderr, d.output_preview].filter(x => typeof x === 'string').join('')
      const inlineOut = lateSum ? inlinePrefix + lateSum.stdout + lateSum.stderr : inlinePrefix
      const lateNote = lateSum?.state === 'preview' ? ` · ${t('timeline.detail.outputPreview')}`
        : lateSum?.state === 'running' ? ` · ${t('transcript.metaLateRunning')}`
        : lateSum?.state === 'incomplete' ? ` · ${t('transcript.metaLateIncomplete')}` : ''
      const exitRaw = d.exit_code
      const exitKnown = exitRaw != null
      const exit = exitKnown ? Number(exitRaw) : null
      let outputNote: string | undefined
      let output: string | undefined
      let outputBytes: number | undefined
      if (inlineOut) { output = inlineOut; outputBytes = inlineOut.length }
      else {
        // The same question the Timeline asks, answered by the same function
        // (#591): nothing printed is not "not captured", and output saved by
        // reference is not either.
        const state = commandOutputState(d)
        // `inline` with no text left (the relay's clean() stripped it all, or
        // the cap cut it) still counted bytes: it is output the row cannot
        // show, so it is the saved-output state, not a row with nothing.
        if (state === 'inline') {
          outputNote = 'saved'
          outputBytes = Number(d.stdout_bytes ?? 0) + Number(d.stderr_bytes ?? 0) || undefined
        }
        else if (state === 'recorded') { outputNote = 'recorded'; outputBytes = io?.len }
        else if (state === 'empty') outputNote = 'empty'
        else if (state === 'saved') outputNote = 'saved'
        else if (state === 'unbracketed') outputNote = 'unbracketed'
        else if (state === 'not-captured') outputNote = 'uncaptured'
        else outputNote = state
      }
      out.push({
        id: e.id, ts: e.timestamp, kind: 'shell', actor: actorOf(e),
        input: `$ ${String(d.command ?? '')}`,
        output, outputBytes, outputNote, stream: lateSum,
        inlinePrefix,
        meta: `${exitKnown ? t('transcript.metaExit', { code: String(exit) }) : t('transcript.metaExitUnknown')}${d.duration_sec != null ? ` · ${d.duration_sec}s` : ''}${mergedOutput(d) ? ` · ${t('transcript.metaPtyMerged')}` : ''}${lateNote}`,
        exitCode: exit,
        shell: typeof d.shell === 'string' ? d.shell : undefined,
        events: [e]
      })
      continue
    }

    if (e.agentType === 'agent') {
      if (sub === 'user_message' || sub === 'assistant_message' || sub === 'thinking') {
        const body = typeof d.full === 'string' ? (d.full as string) : String(d.preview ?? '')
        if (!body) continue
        const turn = TURN_OF[sub]
        // Thinking is read on demand, so its row says how much there is.
        const chars = typeof d.full_length === 'number' ? d.full_length : body.length
        out.push({
          id: e.id, ts: e.timestamp, kind: 'agent-turn',
          actor: String(d.agent ?? 'agent'), label: t(TURN_LABEL[turn]), turn,
          input: body,
          meta: turn === 'thinking' ? t('transcript.chars', { n: chars.toLocaleString() }) : d.model ? String(d.model) : undefined,
          session: sessionOf(d),
          events: [e]
        })
        continue
      }
      if (sub === 'tool_call') {
        const tool = String(d.tool_name ?? 'tool')
        const view = toolInputView(tool, d.tool_input)
        const b: Block = {
          id: e.id, ts: e.timestamp, kind: 'agent-tool',
          actor: String(d.agent ?? 'agent'), label: tool,
          input: view.summary, fields: view.fields,
          outputNote: 'unpaired',
          session: sessionOf(d),
          toolUseId: typeof d.tool_use_id === 'string' ? d.tool_use_id : undefined,
          events: [e]
        }
        const tk = safeToolKey(e)
        const result = tk ? toolPairs.results.get(tk) : undefined
        if (result?.data) {
          b.output = typeof result.data.output === 'string' ? result.data.output : ''
          b.outputBytes = typeof result.data.output_length === 'number' ? result.data.output_length : b.output.length
          b.outputNote = undefined
          b.spawnedAgentId = spawnedOf(result.data)
          b.events.push(result)
        } else if (tk) pendingTool.set(tk, b)
        out.push(b)
        continue
      }
      if (sub === 'tool_interrupted') {
        const tk = safeToolKey(e)
        const b = tk ? pendingTool.get(tk) : undefined
        if (b) {
          b.outputNote = 'interrupted'
          b.events.push(e)
          pendingTool.delete(tk!)
        } else {
          out.push({
            id: e.id, ts: e.timestamp, kind: 'agent-tool', actor: String(d.agent ?? 'agent'),
            input: t('transcript.toolInterrupted'), outputNote: 'interrupted', session: sessionOf(d), events: [e]
          })
        }
        continue
      }
      if (sub === 'tool_result') {
        const body = typeof d.output === 'string' ? (d.output as string) : ''
        const tk = safeToolKey(e)
        if (tk && toolPairs.calls.has(tk)) continue
        const b = tk ? pendingTool.get(tk) : undefined
        if (b) {
          b.output = body
          b.outputBytes = typeof d.output_length === 'number' ? (d.output_length as number) : body.length
          b.outputNote = undefined
          b.spawnedAgentId = spawnedOf(d)
          b.events.push(e)
          pendingTool.delete(tk!)
        } else {
          out.push({
            id: e.id, ts: e.timestamp, kind: 'agent-tool', actor: String(d.agent ?? 'agent'),
            input: t('transcript.toolResultUnpaired'), output: body, session: sessionOf(d), events: [e]
          })
        }
        continue
      }
      // A producer that reports a tool run as ONE event (`codex_tool`,
      // `opencode_tool`: input and `output_preview` together, no tool_use_id)
      // has nothing to pair — the row is already the whole call and result.
      if (sub.endsWith('_tool') && d.tool_input !== undefined) {
        const preview = typeof d.output_preview === 'string' ? d.output_preview : undefined
        const tool = String(d.tool ?? d.tool_name ?? 'tool')
        const view = toolInputView(tool, d.tool_input)
        out.push({
          id: e.id, ts: e.timestamp, kind: 'agent-tool',
          actor: String(d.agent ?? 'agent'), label: tool,
          input: view.summary, fields: view.fields,
          output: preview, outputBytes: preview?.length,
          outputNote: preview === undefined ? 'uncaptured' : undefined,
          session: sessionOf(d),
          events: [e]
        })
      }
      continue
    }

    if (e.agentType === 'scanner') {
      const flow = typeof d.flow_id === 'string' ? (d.flow_id as string) : null
      if (sub === 'http_request_start') {
        const b: Block = {
          id: e.id, ts: e.timestamp, kind: 'http', actor: actorOf(e),
          input: `${d.method ?? 'GET'} ${d.url ?? ''}`,
          outputNote: 'pending',
          events: [e]
        }
        if (flow) pendingHttp.set(flow, b)
        out.push(b)
        continue
      }
      if (sub === 'http_response') {
        const b = flow ? pendingHttp.get(flow) : undefined
        const preview = typeof d.response_preview === 'string' ? (d.response_preview as string) : ''
        const len = typeof d.content_length === 'number' ? (d.content_length as number) : undefined
        if (b) {
          b.output = preview || undefined
          b.outputBytes = len
          const body = responseBodyState(d)
          b.outputNote = body === 'inline' ? undefined : body === 'not-captured' ? 'uncaptured' : body
          b.meta = `${d.status}${d.duration_ms != null ? ` · ${d.duration_ms}ms` : ''}`
          b.events.push(e)
          if (flow) pendingHttp.delete(flow)
        } else {
          out.push({
            id: e.id, ts: e.timestamp, kind: 'http', actor: actorOf(e),
            input: `${d.method ?? ''} ${d.url ?? ''}`, output: preview || undefined,
            outputBytes: len, meta: String(d.status ?? ''), events: [e]
          })
        }
        continue
      }
      continue
    }

    if (e.agentType === 'marker') {
      // A correction is not a turn in the transcript. It carries `title` under
      // the marker's own name, so an unguarded row would read '⚑ undefined' for
      // a severity-only amendment; and even a title amendment would appear as a
      // second finding beside the one it corrects. The transcript reads the
      // conversation, not the audit of it — the Timeline Inspector is where
      // amendments are read.
      if (d.subtype === 'amended' && typeof d.markerId === 'string') continue
      out.push({
        id: e.id, ts: e.timestamp, kind: 'marker', actor: actorOf(e),
        input: `⚑ ${d.title ?? ''}`, output: typeof d.notes === 'string' && d.notes ? (d.notes as string) : undefined,
        meta: String(d.severity ?? ''), events: [e]
      })
      continue
    }

    if (e.agentType === 'loot') {
      const matches = Array.isArray(d.matches) ? (d.matches as Array<Record<string, unknown>>) : []
      out.push({
        id: e.id, ts: e.timestamp, kind: 'loot', actor: actorOf(e),
        input: `◆ ${matches.map((m) => m.type).join(', ') || 'loot'}`,
        // A capped event (#695) stored only part of what it found.
        meta: d.matches_truncated === true && typeof d.matches_total === 'number'
          ? t('loot.itemsOfTotal', { count: matches.length, total: d.matches_total })
          : `${matches.length} match${matches.length === 1 ? '' : 'es'}`,
        events: [e]
      })
    }
  }
  return out
}

export default function TranscriptView({ onOpenInTimeline, active = true, reading, externalQuery, sessionExport }: {
  onOpenInTimeline?: (id: string, ts: number) => void
  active?: boolean
  reading?: 'io' | 'ai'
  externalQuery?: string
  sessionExport?: Extract<ExportRequest['subset'],{kind:'session'}>
}): JSX.Element {
  const { t } = useI18n()
  const { filter: sharedFilter, clearAll: clearSharedConditions } = useSharedFilter()
  const unsupportedExport = useMemo<ExportRequest>(() => ({ format: 'json', subset: { kind: 'selection', projection: 'events', filter: toEventFilter(sharedFilter) } }), [sharedFilter])
  // Blocks and pair completion are not a raw event predicate.
  const [events, setEvents] = useState<Ev[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [query, setQuery] = useState('')
  // The query handed in is the one to load from the start. Waiting out the
  // typing debounce below first loaded the page without it: an AI session's
  // tab showed every session's rows for 300 ms, then cleared and reloaded,
  // and a place the reader had taken in between was lost.
  const [activeQuery, setActiveQuery] = useState(externalQuery ?? '')
  const [kinds, setKinds] = useState<Set<Kind>>(new Set())
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [bucketPages, setBucketPages] = useState<Record<string, BucketPageState>>({})
  const [toolSession, setToolSession] = useState<ToolSessionInfo | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const loadSeqRef = useRef(0)
  // Where the operator is reading. Rows arriving above that point must not
  // move it, and an operator parked at the live end should stay there.
  const followRef = useRef(false)
  const anchorRef = useRef<{ id: string; offset: number } | null>(null)
  // Rows newer than any the reader has had on screen, counted while they are
  // away from the live end. Older pages they asked for are not news.
  const newestSeenRef = useRef<number | null>(null)
  const [unseen, setUnseen] = useState(0)

  useEffect(() => {
    if (!active) return
    const id = setTimeout(() => setActiveQuery(externalQuery ?? query), 300)
    return () => clearTimeout(id)
  }, [query, externalQuery, active])

  // Spec 017: the parse happens here, so the surface can show how it read the
  // query and a half-typed condition never becomes a store query at all.
  const parse: ParseOutcome | null = useMemo(
    () => (activeQuery.trim() ? parseQuery(activeQuery) : null),
    [activeQuery]
  )
  const backendQuery = parse?.ok ? parse.parsed : null
  const parseFailed = parse !== null && !parse.ok

  const buckets = useMemo(() => TRANSCRIPT_BUCKETS.filter(bucket =>
    (!sharedFilter.agentType || bucket.agentType === sharedFilter.agentType)
    && (!reading || (reading === 'ai' ? bucket.agentType === 'agent' : ['shell', 'scanner'].includes(bucket.agentType)))
  ), [sharedFilter.agentType, reading])

  // One page of one bucket: the newest when there is no cursor.
  const fetchPage = useCallback(async (bucket: { agentType: string; limit: number }, cursor?: string | null): Promise<EventPage> => (
    backendQuery
      ? unlessProjectChanged(await window.redlog.events.runQuery({
        parsed: backendQuery,
        ...(sessionExport ? {snapshot:sessionExport.snapshot} : {}),
        filter: { ...toEventFilter(sharedFilter), agentType: bucket.agentType },
        limit: bucket.limit,
        ...(cursor ? { cursor } : {})
      }))
      : await window.redlog.events.queryPage({
        ...toEventFilter(sharedFilter),
        ...bucket,
        // Background-output chunks belong to their command, not beside it.
        excludeHousekeeping: true,
        ...(cursor ? { cursor } : {})
      })
  ) as EventPage, [backendQuery, sharedFilter.targetId, sharedFilter.timeRange, sharedFilter.inScopeOnly, sharedFilter.hidePersonal, sharedFilter.tier, sessionExport?.snapshot])

  // Read by the async merges, which must see the rows of the moment they
  // finish rather than the render that started them.
  const eventsRef = useRef<Ev[]>(events)
  eventsRef.current = events

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setLoadingOlder(false)
    setLoadError(null)
    setEvents([])
    setBucketPages({})
    newestSeenRef.current = null
    setUnseen(0)
    try {
      // Balanced per-type query so high-volume types (HTTP/scanner) don't
      // crowd out AI conversation and shell events.
      const results = await Promise.all(buckets.map(async (bucket) => ({ bucket, page: await fetchPage(bucket) })))
      if (seq !== loadSeqRef.current) return
      const seen = new Set<string>()
      const merged: Ev[] = []
      const pages: Record<string, BucketPageState> = {}
      setToolSession(results.map((r) => (r.page as { toolSession?: ToolSessionInfo }).toolSession).find(Boolean) ?? null)
      for (const { bucket, page } of results) {
        pages[bucket.agentType] = { nextCursor: page.nextCursor, hasMore: page.hasMore }
        for (const e of page.items as Ev[]) {
          if (!seen.has(e.id)) { seen.add(e.id); merged.push(e) }
        }
      }
      const completed = await completeToolPairs(merged)
      if (seq !== loadSeqRef.current) return
      completed.sort(compareEventOrder)
      setEvents(completed)
      if (reading) setExpanded(prev => new Set([...prev, ...completed.map(event => event.id)]))
      setBucketPages(pages)
    } catch (error: unknown) {
      if (seq === loadSeqRef.current) setLoadError(error instanceof Error ? error.message : String(error))
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [buckets, fetchPage, reading])

  // A new batch re-reads the newest page of each bucket and merges it in.
  // Clearing and reloading everything blanked the list, threw away the older
  // pages the operator had loaded and lost their place — on every batch, which
  // an active agent session produces several times a second. Batches that
  // arrive while a refresh is in flight collapse into one more refresh.
  const refreshingRef = useRef(false)
  const refreshAgainRef = useRef(false)
  const refreshHead = useCallback(async (): Promise<void> => {
    if (refreshingRef.current) { refreshAgainRef.current = true; return }
    refreshingRef.current = true
    const seq = loadSeqRef.current
    try {
      const results = await Promise.all(buckets.map(async (bucket) => ({ bucket, page: await fetchPage(bucket) })))
      if (seq !== loadSeqRef.current) return
      const known = new Set(eventsRef.current.map((event) => event.id))
      // More arrived than one page holds: the head no longer meets what is
      // loaded, and merging would leave a hole that reads as nothing happening.
      if (results.some(({ page }) => page.hasMore && !page.items.some((event) => known.has(event.id)))) {
        void load()
        return
      }
      const incoming = results.flatMap(({ page }) => page.items)
      if (incoming.every((event) => known.has(event.id))) return
      const completed = await completeToolPairs(mergeEvents(eventsRef.current, incoming))
      if (seq !== loadSeqRef.current) return
      setEvents((current) => mergeEvents(current, completed))
    } catch {
      // The rows on screen are still correct, only not the newest; the next
      // batch tries again.
    } finally {
      refreshingRef.current = false
      if (refreshAgainRef.current) {
        refreshAgainRef.current = false
        void refreshHead()
      }
    }
  }, [buckets, fetchPage, load])

  const loadOlder = useCallback(async () => {
    if (loadingOlder) return
    const seq = loadSeqRef.current
    const pending = buckets.filter((bucket) => bucketPages[bucket.agentType]?.hasMore && bucketPages[bucket.agentType]?.nextCursor)
    if (pending.length === 0) return
    setLoadingOlder(true)
    setLoadError(null)
    try {
      const results = await Promise.all(pending.map(async (bucket) => ({
        bucket,
        page: await fetchPage(bucket, bucketPages[bucket.agentType].nextCursor)
      })))
      if (seq !== loadSeqRef.current) return
      const completed = await completeToolPairs(mergeEvents(eventsRef.current, results.flatMap(({ page }) => page.items)))
      if (seq !== loadSeqRef.current) return
      setEvents((current) => mergeEvents(current, completed))
      setBucketPages((current) => {
        const next = { ...current }
        for (const { bucket, page } of results) {
          next[bucket.agentType] = { nextCursor: page.nextCursor, hasMore: page.hasMore }
        }
        return next
      })
    } catch (error: unknown) {
      if (seq === loadSeqRef.current) setLoadError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoadingOlder(false)
    }
  }, [bucketPages, buckets, fetchPage, loadingOlder])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    void window.redlog.operators.list().then((ops) => {
      const m: Record<string, string> = {}
      for (const o of ops as Array<{ id: string; name: string }>) m[o.id] = o.name
      setNames(m)
    }).catch(() => {})
  }, [])
  const headStale = useRef(false)
  // Batches are gathered for LIVE_BATCH_MS: an agent session writes several a
  // second, and each re-read rebuilds every block on the page.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = window.redlog.events.onNewBatch(() => {
      if (sessionExport) return
      if (!active) { headStale.current = true; return }
      if (timer === null) timer = setTimeout(() => { timer = null; void refreshHead() }, LIVE_BATCH_MS)
    })
    return () => { off(); if (timer !== null) clearTimeout(timer) }
  }, [refreshHead, active, sessionExport])
  useEffect(() => {
    if (active && headStale.current) { headStale.current = false; void refreshHead() }
  }, [active, refreshHead])

  // What background commands printed after their prompt came back. It belongs
  // to the command's own block, so it is read per command rather than listed.
  const [lateOutput, setLateOutput] = useState<Record<string, LateOutputSummary>>({})
  useEffect(() => {
    const ids = events
      .flatMap(e => {
        const id = e.agentType === 'shell' && e.data?.subtype === 'command_end' && streamedCommandId(e.data)
        return id ? [id] : []
      })
    if (ids.length === 0) { setLateOutput((cur) => (Object.keys(cur).length === 0 ? cur : {})); return }
    let live = true
    void Promise.all([...new Set(ids)].map((id) => readCommandStream(id)
      .then(output => [id, output] as const)
      .catch(() => null)))
      .then((pairs) => {
        if (live) setLateOutput(Object.fromEntries(pairs.filter((p): p is readonly [string, LateOutputSummary] => p !== null)))
      })
    return () => { live = false }
  }, [events])

  // #15: which AI tool calls on the page a captured row names. Asked again
  // when the calls change or a captured row naming one arrives; the previous
  // answer stays on screen meanwhile, so the labels do not blink. A call the
  // lookup has not answered for carries no provenance rather than a wrong one,
  // and if it fails the calls stay without one.
  const built = useMemo(() => buildBlocks(events, names, t, lateOutput), [events, names, t, lateOutput])
  const keyJson = useMemo(() => JSON.stringify([causeKeys(built), causedRows(events)]), [built, events])
  const [evidence, setEvidence] = useState<CauseEvidence>(() => ({ asked: new Set(), found: new Map() }))
  useEffect(() => {
    const [keys] = JSON.parse(keyJson) as [ToolCauseKey[], number]
    if (keys.length === 0) return
    let live = true
    Promise.resolve().then(() => window.redlog.events.toolCauseEvidence(keys))
      .then((rows) => {
        if (!live) return
        const found = new Map<string, ToolCauseEvidence[]>()
        for (const row of rows) found.set(row.toolUseId, [...(found.get(row.toolUseId) ?? []), row])
        setEvidence({ asked: new Set(keys.map((k) => k.toolUseId)), found })
      })
      .catch(() => { /* no provenance is shown; the rows themselves are intact */ })
    return () => { live = false }
  }, [keyJson])

  const blocks = useMemo(
    () => built.map((b) => ({ ...b, ...provenanceOf(b, evidence) })),
    [built, evidence]
  )

  // #15: the hosts the AI tool calls on the page aim at, for the target
  // filter. Asked when the calls change; a failed ask leaves the filter with
  // the captured rows' targets only.
  const toolIds = useMemo(() => JSON.stringify(built.filter((b) => b.kind === 'agent-tool').map((b) => b.id).slice(-2000)), [built])
  const [toolTargets, setToolTargets] = useState<ReadonlyMap<string, string>>(() => new Map())
  useEffect(() => {
    const ids = JSON.parse(toolIds) as string[]
    if (reading !== 'ai' || ids.length === 0) return
    let live = true
    Promise.resolve().then(() => window.redlog.events.toolTargets(ids))
      .then((rows) => { if (live) setToolTargets(new Map(rows.map((r) => [r.eventId, r.target]))) })
      .catch(() => { /* the filter offers the captured rows' targets only */ })
    return () => { live = false }
  }, [toolIds, reading])
  const [targetFilter, setTargetFilter] = useState('')
  const [verifiedOnly, setVerifiedOnly] = useState(false)
  const targetOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const b of blocks) for (const target of targetsOf(b, toolTargets)) counts.set(target, (counts.get(target) ?? 0) + 1)
    return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  }, [blocks, toolTargets])
  const filtering = reading === 'ai' && (targetFilter !== '' || verifiedOnly)
  const hasMore = Object.values(bucketPages).some((page) => page.hasMore)

  // #15: the AI reading's view switch and its grouping. The io reading has no
  // agent rows, so it has neither.
  const agentReading = reading !== 'io'
  const [storedMode, setMode] = useTranscriptMode()
  const mode = agentReading ? storedMode : 'full'
  // A session's export carries the reading on screen, which only Markdown
  // uses (C3.3a); declared after the mode it reads.
  useContributeExport(active ? sessionExport ? {label:t('activity.export.session'),request:{format:'json',subset:sessionExport,transcriptMode:mode}} : { label: t('export.current'), request: unsupportedExport, disabledReason: t('export.transcriptLimit') } : null)
  const ofKind = useMemo(() => blocks.filter((b) => (!kinds.size || kinds.has(b.kind))
    && (!filtering || ((!verifiedOnly || b.provenance === 'verified') && (targetFilter === '' || targetsOf(b, toolTargets).includes(targetFilter))))),
  [blocks, kinds, filtering, verifiedOnly, targetFilter, toolTargets])
  const shown = useMemo(
    // Text is matched by the store now. Filtering again over the rendered
    // block would drop a row whose match lies in a field the block does not
    // show, making the answer depend on the presentation. Kind and mode stay
    // local; kind is labelled as such, and the mode is the pressed switch.
    () => filterForMode(ofKind, mode),
    [ofKind, mode]
  )
  const [collapsedTurns, setCollapsedTurns] = useState<Set<string>>(new Set())

  // Blocks are built oldest first (a tool result pairs with the call before it).
  // The list shows newest first by default — what just happened is what is
  // looked for — and the operator can flip it.
  const [newestFirst, setNewestFirst] = useState<boolean>(() => {
    try { return localStorage.getItem('redlog.transcript.order') !== 'oldest' } catch { return true }
  })
  const toggleOrder = (): void => setNewestFirst((v) => {
    try { localStorage.setItem('redlog.transcript.order', v ? 'oldest' : 'newest') } catch { /* order is a convenience only */ }
    return !v
  })
  // An empty page owes that to the conditions when any narrows it: the shared
  // bar's, a kind chip, or a typed query. Only the first two, and the Transcript's own query box, can be cleared
  // from here; a query handed in by the workspace is cleared in its own bar.
  const narrowedByBar = narrowsEvents(toEventFilter(sharedFilter))
  const clearable = narrowedByBar || kinds.size > 0 || filtering || (externalQuery === undefined && query !== '')
  const narrowedHere = clearable || activeQuery.trim() !== ''
  const clearConditions = (): void => { clearSharedConditions(); setKinds(new Set()); setQuery(''); setTargetFilter(''); setVerifiedOnly(false) }

  // Render order only: everything else stays oldest first. A turn reads top
  // down in either order.
  const ordered = useMemo(
    () => orderEntries(groupTranscript(shown, { turns: mode !== 'commands' }), newestFirst),
    [shown, newestFirst, mode]
  )
  const [renderLimit, setRenderLimit] = useState(RENDER_STEP)
  const hiddenEarlier = Math.max(0, ordered.length - renderLimit)
  const displayed = useMemo(
    () => hiddenEarlier === 0 ? ordered : newestFirst ? ordered.slice(0, renderLimit) : ordered.slice(hiddenEarlier),
    [ordered, hiddenEarlier, newestFirst, renderLimit]
  )

  // `active` false: the panel is not shown (its session tab or reading is not
  // the current one, and it is display:none). Its body then has no layout:
  // scrollTop and every row's offsetTop read 0, which would record the reader
  // at the live end. The place is left as it was last measured on screen.
  const recordPosition = useCallback((): void => {
    const body = bodyRef.current
    if (!body || !active) return
    followRef.current = newestFirst
      ? body.scrollTop <= LIVE_EDGE_PX
      : body.scrollHeight - body.scrollTop - body.clientHeight <= LIVE_EDGE_PX
    if (followRef.current) setUnseen(0)
    anchorRef.current = null
    for (const el of body.querySelectorAll<HTMLElement>('[data-block-id]')) {
      if (el.offsetTop + el.offsetHeight > body.scrollTop) {
        anchorRef.current = { id: el.dataset.blockId ?? '', offset: el.offsetTop - body.scrollTop }
        break
      }
    }
  }, [newestFirst, active])

  // Before paint, put the reader back: at the live end if they were there,
  // otherwise with the row they were reading at the same height. The body
  // opts out of the browser's own scroll anchoring so only this moves it.
  useLayoutEffect(() => {
    const body = bodyRef.current
    const anchor = anchorRef.current
    const newest = shown.length > 0 ? shown[shown.length - 1].ts : null
    const seen = newestSeenRef.current
    if (seen !== null && !followRef.current) {
      const fresh = shown.filter((b) => b.ts > seen).length
      if (fresh > 0) setUnseen((n) => n + fresh)
    }
    if (newest !== null && (seen === null || newest > seen)) newestSeenRef.current = newest
    // Hidden: nothing to measure or move. Shown again (`active` is a
    // dependency for this): put the reader back from the place last measured
    // on screen, with any rows that changed meanwhile.
    if (!active) return
    if (body && followRef.current) {
      body.scrollTop = newestFirst ? 0 : body.scrollHeight
    } else if (body && anchor) {
      for (const el of body.querySelectorAll<HTMLElement>('[data-block-id]')) {
        if (el.dataset.blockId === anchor.id) { body.scrollTop = el.offsetTop - anchor.offset; break }
      }
    }
    recordPosition()
  }, [displayed, recordPosition, active])

  const toLiveEnd = (): void => {
    const body = bodyRef.current
    if (body) body.scrollTop = newestFirst ? 0 : body.scrollHeight
    recordPosition()
  }
  // Always rendered and zero-height, so the button appearing does not itself
  // push the rows it is about down.
  const unseenButton = (
    <div className={`sticky ${newestFirst ? 'top-0' : 'bottom-0'} z-10 h-0 flex justify-center`}>
      {unseen > 0 && (
        <Button size="compact" type="button" data-testid="transcript-unseen" onClick={toLiveEnd}
          className={`${newestFirst ? '' : '-translate-y-full'} h-fit shadow`}>
          {t('transcript.unseen', { n: unseen })}
        </Button>
      )}
    </div>
  )

  const copyStep = useCallback(async (b: Block) => {
    // The copied step names the speaker and keeps every input field.
    const step = { ...b, actor: b.label ? `${b.actor} ${b.label}` : b.actor, input: b.fields?.length ? toolInputText({ summary: b.input, fields: b.fields }) : b.input }
    if (await writeClipboard(blockToMarkdown(step, t))) toast(t('transcript.stepCopied'), 'success')
    else toast(t('transcript.copyFailed'), { type: 'error', why: t('transcript.copyFailedWhy') })
  }, [t])

  const toggleKind = (k: Kind): void => setKinds((prev) => {
    const next = new Set(prev)
    if (next.has(k)) next.delete(k); else next.add(k)
    return next
  })

  // What loads older rows (and says it could not) sits where they would appear:
  // below the list when newest is on top, above it when oldest is.
  const olderBlock = (
    <>
        {hiddenEarlier > 0 && (
          <Button size="compact" level="quiet" type="button" data-testid="transcript-render-more" className="w-full"
            onClick={() => setRenderLimit((n) => n + RENDER_STEP)}>
            {t('transcript.renderMore', { n: Math.min(RENDER_STEP, hiddenEarlier), total: hiddenEarlier })}
          </Button>
        )}
        {!loading && loadError && (
          <div data-testid="transcript-load-error" role="alert" className="rounded border border-redlog-danger/40 bg-redlog-danger/12 px-3 py-2 text-xs text-redlog-text">
            <div>{t(events.length > 0 ? 'transcript.loadOlderFailed' : 'transcript.loadFailed')}</div>
            <div className="mt-1 truncate font-mono text-redlog-text-faint" title={loadError}>{loadError}</div>
            <button type="button" onClick={() => void (events.length > 0 ? loadOlder() : load())} className="mt-2 text-redlog-danger underline hover:text-redlog-text">
              {t('common.retry')}
            </button>
          </div>
        )}
        {!loading && hasMore && (
          <button type="button" onClick={() => void loadOlder()} disabled={loadingOlder} className="w-full rounded border border-redlog-warn/30 bg-redlog-warn/12 px-3 py-2 text-xs text-redlog-warn hover:bg-redlog-warn/12 disabled:text-redlog-text-faint">
            {loadingOlder ? t('transcript.loadingOlder') : t('transcript.loadOlder')}
          </button>
        )}
    </>
  )

  const KINDS: Kind[] = ['shell', 'agent-turn', 'agent-tool', 'http', 'marker', 'loot']

  return (
    <div className="h-full flex flex-col">
      <div className="flex flex-wrap items-center gap-2 gap-y-1 px-4 py-2 border-b border-redlog-border-subtle shrink-0">
        {!reading && <h1 className="text-sm font-semibold text-redlog-text">{t('transcript.title')}</h1>}
        <span className="text-xs text-redlog-text-faint font-mono">{t(reading === 'ai' ? 'transcript.countAi' : 'transcript.count', { n: shown.length })}</span>
        {!loading && (!loadError || events.length > 0) && (
          <span data-testid="transcript-completeness" className={`text-xs ${hasMore ? 'text-redlog-warn' : 'text-redlog-safe'}`}>
            {t(backendQuery
              ? (hasMore ? 'transcript.querySubset' : 'transcript.queryComplete')
              : (hasMore ? 'transcript.recentSubset' : 'list.allLoaded'))}
          </span>
        )}
        {externalQuery === undefined && <input
          data-escape-clears=""
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('transcript.filter')}
          className={`min-w-[min(12rem,100%)] flex-1 max-w-md bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs text-redlog-text placeholder-redlog-text-faint focus:border-redlog-border ${FIELD_FOCUS_RING}`}
        />}
        {(!reading || (parse?.ok && parse.parsed.conditions.length > 0)) && <QueryReadout outcome={parse?.ok ? parse : null} testId="transcript-query" unparsableTitle={t('transcript.queryUnparsable')} />}
        {!reading && <div className="flex gap-1">
          {KINDS.map((k) => (
            <button
              key={k}
              onClick={() => toggleKind(k)}
              className={`text-xs font-mono px-1.5 py-0.5 rounded border transition-colors ${
                kinds.size === 0 || kinds.has(k)
                  ? 'text-redlog-text border-redlog-border bg-redlog-elevated/60'
                  : 'text-redlog-text-faint border-redlog-border hover:text-redlog-text-dim'
              }`}
              style={kinds.has(k) ? { color: KIND_COLOR[k], borderColor: `color-mix(in oklab, ${KIND_COLOR[k]} 40%, transparent)` } : undefined}
            >
              {t(`transcript.kind.${k}`)}
            </button>
          ))}
        </div>}
        {agentReading && (
          <div role="group" data-testid="transcript-mode" aria-label={t('transcript.mode.label')} className="flex flex-wrap gap-1">
            {TRANSCRIPT_MODES.map((m) => (
              <Button key={m} size="compact" level="quiet" type="button" data-testid={`transcript-mode-${m}`}
                aria-pressed={mode === m} onClick={() => setMode(m)}>{t(`transcript.mode.${m}`)}</Button>
            ))}
          </div>
        )}
        {reading === 'ai' && (
          <div role="group" data-testid="transcript-filters" aria-label={t('transcript.filters.label')} className="flex flex-wrap items-center gap-1">
            <select data-testid="transcript-target-filter" aria-label={t('transcript.filters.target')} value={targetFilter}
              disabled={targetOptions.length === 0 && targetFilter === ''}
              onChange={(e) => setTargetFilter(e.target.value)}
              className={`max-w-[16rem] truncate rounded border border-redlog-border bg-redlog-elevated px-2 py-1 text-xs text-redlog-text disabled:text-redlog-text-faint ${FIELD_FOCUS_RING}`}>
              <option value="">{targetOptions.length === 0 ? t('transcript.filters.noTargets') : t('transcript.filters.allTargets')}</option>
              {targetFilter !== '' && !targetOptions.some(([target]) => target === targetFilter) && <option value={targetFilter}>{targetFilter}</option>}
              {targetOptions.map(([target, n]) => <option key={target} value={target}>{t('transcript.filters.targetOption', { target, n })}</option>)}
            </select>
            <Button size="compact" level="quiet" type="button" data-testid="transcript-verified-only" aria-pressed={verifiedOnly}
              onClick={() => setVerifiedOnly((v) => !v)}>{t('transcript.filters.verifiedOnly')}</Button>
          </div>
        )}
        {reading === 'ai' && sessionExport && active && <SessionMarkdownExport />}
        <Button size="compact" level="quiet"
          type="button"
          data-testid="transcript-order"
          onClick={toggleOrder}
          title={t('transcript.orderHint')}
        >
          {newestFirst ? t('transcript.orderNewest') : t('transcript.orderOldest')}
        </Button>
      </div>

      <div ref={bodyRef} onScroll={recordPosition} data-testid="transcript-body" className={`relative flex-1 min-h-0 overflow-y-auto [overflow-anchor:none] ${SCROLL_GUTTER} px-4 py-3 space-y-2`}>
        {/* Unparsable is its own state. It is not a failure — nothing was
            asked — and it is emphatically not an empty result, which would
            invite reading a typo as proof the evidence is absent. */}
        <QueryReadout outcome={parseFailed && parse && !parse.ok ? parse : null} testId="transcript-query" unparsableTitle={t('transcript.queryUnparsable')} />
        {toolSession && (
          <div data-testid="transcript-tool-session" role="status" className="rounded border border-redlog-cyan/40 bg-redlog-cyan/10 px-3 py-2 text-xs text-redlog-cyan">
            <div>{t('transcript.queryToolSession', { tool: toolSession.toolUseId, session: toolSession.sessionId })}</div>
            {toolSession.otherSessionIds.length > 0 && (
              <div className="mt-1 text-redlog-text-dim">
                {t('transcript.queryToolSessionOthers', { count: toolSession.otherSessionIds.length })}
              </div>
            )}
          </div>
        )}
        {/* The limit of what a term can reach, stated where the term is used.
            Output the hook never captured inline lives in a recording, so an
            unmatched term is not evidence the output never held it. */}
        {backendQuery && backendQuery.text !== '' && (
          <p data-testid="transcript-query-coverage" className="text-xs text-redlog-text-faint">
            {t('transcript.queryCoverage')}
          </p>
        )}
        {kinds.size > 0 && (
          <p data-testid="transcript-kind-local" className="text-xs text-redlog-warn">
            {t('transcript.kindLoadedOnly')}
          </p>
        )}
        {filtering && (
          <p data-testid="transcript-filter-local" className="text-xs text-redlog-warn">
            {t(hasMore ? 'transcript.filters.loadedOnly' : 'transcript.filters.applied')}
          </p>
        )}
        {loading && <p className="text-xs text-redlog-text-faint">{t('transcript.loading')}</p>}
        {!loading && !loadError && shown.length === 0 && (
          reading && buckets.length === 0 && TRANSCRIPT_BUCKETS.some(bucket => bucket.agentType === sharedFilter.agentType)
            ? <p role="status" className="text-xs text-redlog-text-dim">{t('workspace.noScopeMatches')}</p>
            : buckets.length === 0
            ? (
              <UnappliedFilterNotice
                title={t('filter.unappliedTitle', { condition: `${t('filter.type')}: ${sharedFilter.agentType}` })}
                reason={t('filter.unappliedTranscriptType', {
                  types: TRANSCRIPT_BUCKETS.map((bucket) => bucket.agentType).join(', ')
                })}
              />
            )
            : ofKind.length > 0
            // Rows exist; this view leaves them out. Not "no transcript yet".
            ? (
              <p data-testid="transcript-empty-mode" role="status" className="text-sm text-redlog-text-faint">
                {t('transcript.mode.empty')}
                <Button size="compact" level="quiet" className="ml-2" onClick={() => setMode('full')}>{t('transcript.mode.full')}</Button>
              </p>
            )
            : narrowedHere
            ? (
              <p data-testid="transcript-empty-filtered" role="status" className="text-sm text-redlog-text-faint">
                {t('search.noEventsFiltered')}
                {clearable && <Button size="compact" level="quiet" data-testid="transcript-clear-conditions" className="ml-2" onClick={clearConditions}>{t('filter.clearAll')}</Button>}
              </p>
            )
            : (
              <EmptyState
                icon={AlignLeft}
                // The AI reading is empty when no agent worked here, even in a
                // project full of other activity: say that, not "nothing yet".
                title={t(reading === 'ai' ? 'transcript.emptyAi' : 'transcript.empty')}
                reason={t(reading === 'ai' ? 'transcript.emptyAiReason' : 'transcript.emptyReason')}
              />
            )
        )}
        {!newestFirst && olderBlock}
        {newestFirst && unseenButton}
        {displayed.map((entry) => renderEntry(entry))}
        {!newestFirst && unseenButton}
        {newestFirst && olderBlock}
      </div>
    </div>
  )

  /** A block, then the subagents its tool call started, indented under it. */
  function renderWithSpawned(b: Block, spawned: Record<string, Array<TranscriptEntry<Block> & { type: 'session' }>> | undefined, parent?: BlockSession): JSX.Element {
    const children = spawned?.[b.id]
    if (!children?.length) return renderBlock(b)
    return (
      <div key={b.id} className="space-y-2">
        {renderBlock(b)}
        <div data-testid="transcript-spawned" data-tool-use-id={b.toolUseId} className="space-y-2 border-l border-redlog-border-subtle pl-3">
          {children.map((child) => renderEntry(child, parent, b.label ?? ''))}
        </div>
      </div>
    )
  }

  function renderEntry(entry: TranscriptEntry<Block>, parent?: BlockSession, spawnedBy?: string): JSX.Element {
    if (entry.type === 'block') return renderWithSpawned(entry.block, entry.spawned, parent)
    if (entry.type === 'session') {
      const { session } = entry
      // A subagent inside its parent session shares the parent's agent and id.
      // Under a tool call it shares the agent and keeps its own id.
      const nested = parent !== undefined && parent.agent === session.agent && parent.id === session.id
      const sameAgent = parent !== undefined && parent.agent === session.agent
      const label = `${session.subagent ? `${t('transcript.subagent')} ` : ''}${agentSourceName(session.agent)} ${session.id}`
      return (
        <section key={entry.key} data-testid="transcript-session" data-session-id={session.id} data-subagent={session.subagent ? 'true' : undefined}
          aria-label={spawnedBy !== undefined ? `${label}, ${t('transcript.spawnedBy', { tool: spawnedBy })}` : label} className="space-y-2">
          <h2 className="flex items-center gap-2 min-w-0 text-xs font-normal">
            {session.subagent && <span className="text-redlog-text shrink-0">{t('transcript.subagent')}</span>}
            {!sameAgent && <span className="text-redlog-text-dim shrink-0">{agentSourceName(session.agent)}</span>}
            {!nested && <span title={session.id} className="text-redlog-text-faint font-mono truncate">{session.id}</span>}
          </h2>
          <div className="space-y-2 border-l border-redlog-border-subtle pl-3">
            {entry.entries.map((child) => renderEntry(child, session))}
          </div>
        </section>
      )
    }
    const [prompt] = entry.blocks
    const open = !collapsedTurns.has(entry.id)
    const steps = entry.blocks.length - 1
    return (
      <div key={entry.id} data-testid="transcript-turn" data-turn-id={entry.id} className="space-y-2">
        <button type="button" data-testid="transcript-turn-toggle" aria-expanded={open}
          aria-label={[formatTime(prompt.ts, { seconds: true }), prompt.input.split('\n')[0].slice(0, 200), steps > 0 ? t('transcript.turnSteps', { n: steps }) : ''].filter(Boolean).join(' ')}
          onClick={() => setCollapsedTurns((prev) => {
            const next = new Set(prev)
            if (next.has(entry.id)) next.delete(entry.id); else next.add(entry.id)
            return next
          })}
          className={`flex w-full min-w-0 items-center gap-2 rounded px-1 py-0.5 text-left text-xs text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text ${FIELD_FOCUS_RING}`}>
          {open ? <ChevronDown size={16} strokeWidth={1.5} aria-hidden className="shrink-0" /> : <ChevronRight size={16} strokeWidth={1.5} aria-hidden className="shrink-0" />}
          {/* Open, the prompt row below carries the time and the text; folded,
              its time and first line stand in. The label keeps the toggle named. */}
          <span className="font-mono tabular-nums shrink-0">{open ? '' : formatTime(prompt.ts, { seconds: true })}</span>
          <span className="min-w-0 flex-1 truncate text-redlog-text">{open ? '' : prompt.input.split('\n')[0].slice(0, 200)}</span>
          {steps > 0 && <span className="font-mono tabular-nums shrink-0">{t('transcript.turnSteps', { n: steps })}</span>}
        </button>
        {open && <div className="space-y-2">{entry.blocks.map((b) => renderWithSpawned(b, entry.spawned, parent))}</div>}
      </div>
    )
  }

  function renderBlock(b: Block): JSX.Element {
          // Thinking opens under its own key, so the AI reading's open-all
          // leaves it folded and the conversation reads first.
          const thinking = b.turn === 'thinking'
          const openKey = thinking ? `${b.id}:thinking` : b.id
          const revealed = expanded.has(openKey)
          const folds = b.kind === 'agent-turn' || b.kind === 'agent-tool'
          const outputUnavailable = b.kind === 'shell' && !b.output && (b.outputNote === 'interactive' || b.outputNote === 'uncaptured')
          const hasOutput = !outputUnavailable && (!!b.output || !!b.outputNote)
          const big = (b.output?.length ?? 0) > MAX_INLINE
          const fullyExpanded = expanded.has(`${b.id}:full`)
          const markedOutput = revealed && b.stream ? commandStreamText(b.stream, t('content.outputGap'), b.inlinePrefix) : b.output
          const displayBody = revealed ? (big && !fullyExpanded ? markedOutput?.slice(0, MAX_INLINE) : markedOutput) : undefined
          const savedSource = [...b.events].reverse().find(event => typeof event.engagementId === 'string' && event.engagementId)
          const readerOpen = expanded.has(`${b.id}:reader`)
          const literal = backendQuery?.text ?? ''
          const matchAt = literal && b.kind !== 'loot' ? (b.output ?? '').toLocaleLowerCase().indexOf(literal.toLocaleLowerCase()) : -1
          const previewStart = matchAt >= 0 ? Math.max(0, matchAt - 40) : 0
          const preview = b.output?.slice(previewStart, previewStart + 160).replace(/[\r\n]+/g, ' ')
          const partial = b.events.some(event => capturedContentIsPartial(event.data ?? {}))
          // Source time and receipt time (Domain Invariant #8). They are equal
          // for anything captured live, which is almost everything — so the row
          // shows one time, and the second only earns its place in the row when
          // the two actually diverge: a replayed transcript, a spool that was
          // offline. Printing both unconditionally cost ~150px of a header
          // whose only flexible element is the actor name, to say the same
          // thing twice.
          const recordedAt = b.events[0]?.createdAt ?? b.ts
          // `lag` gates the badge and has a floor, because a sub-second gap is
          // not worth a mark in the row. `diverged` gates the tooltip and has
          // none: Invariant #8 is about every displayed result, so whenever the
          // two times are not the same number the row has to be able to say so.
          const diverged = recordedAt !== b.ts
          const lag = formatLag(recordedAt - b.ts, t)
          const timeTitle = diverged
            ? t('transcript.lagTitle', {
              occurred: formatDateTime(b.ts, { seconds: true }),
              recorded: formatDateTime(recordedAt, { seconds: true })
            })
            : formatDateTime(b.ts, { seconds: true })
          return (
            <div key={b.id} data-block-id={b.id} data-turn={b.turn} className={`rounded border border-redlog-border/70 ${b.turn === 'user' ? 'bg-redlog-surface' : 'bg-redlog-bg/40'}`}>
              <div className="flex items-center gap-2 px-2.5 py-1.5 border-b border-redlog-border/50">
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: KIND_COLOR[b.kind] }} />
                <span
                  data-testid="transcript-source-time"
                  data-occurred-at={b.ts}
                  title={timeTitle}
                  className="text-xs text-redlog-text-faint font-mono tabular-nums shrink-0 w-16"
                >
                  {formatTime(b.ts, { seconds: true })}
                </span>
                {lag && (
                  <span
                    data-testid="transcript-receipt-time"
                    data-recorded-at={recordedAt}
                    title={timeTitle}
                    className="text-xs text-redlog-warn font-mono tabular-nums shrink-0"
                  >
                    {lag}
                  </span>
                )}
                {b.label && (
                  <span data-testid="transcript-label" title={b.label} className={`text-xs truncate min-w-0 ${b.kind === 'agent-tool' ? 'font-mono' : ''} ${thinking ? 'text-redlog-text-faint' : 'text-redlog-text'}`}>{b.label}</span>
                )}
                <span title={b.actor} className="text-xs text-redlog-text-dim font-mono truncate flex-1">{b.actor}</span>
                {b.provenance && <ProvenanceMark provenance={b.provenance} t={t} />}
                {partial && <span data-testid="transcript-partial" className="text-xs text-redlog-warn">{t('content.partial')}</span>}
                {b.meta && (
                  <span
                    data-testid="transcript-meta"
                    title={exitSignalHint(b.exitCode, t, b.shell)}
                    className={`text-xs font-mono shrink-0 ${typeof b.exitCode === 'number' && b.exitCode !== 0 ? 'text-redlog-warn' : 'text-redlog-text-faint'}`}
                  >{b.meta}</span>
                )}
                {(hasOutput || thinking) && (
                  <button
                    // Stable hook: the e2e reached this by matching the ▶ glyph
                    // inside `button[title]`, which also matched the neighbouring
                    // open-in-timeline control and turned one assertion into a
                    // two-minute locator crawl.
                    data-testid="transcript-toggle"
                    data-expanded={revealed ? 'true' : 'false'}
                    onClick={() => setExpanded((p) => {
                      const next = new Set(p)
                      if (next.has(openKey)) next.delete(openKey); else next.add(openKey)
                      return next
                    })}
                    className="inline-flex items-center gap-1 text-xs text-redlog-text-faint hover:text-redlog-text font-mono shrink-0 transition-colors"
                    title={t(thinking ? (revealed ? 'transcript.thinkingHide' : 'transcript.thinkingShow') : revealed ? 'transcript.collapse' : 'transcript.expand')}
                    aria-label={thinking ? t(revealed ? 'transcript.thinkingHide' : 'transcript.thinkingShow') : undefined}
                    aria-expanded={revealed}
                  >
                    {revealed ? <ChevronDown size={16} strokeWidth={1.5} aria-hidden /> : <ChevronRight size={16} strokeWidth={1.5} aria-hidden />}{b.outputBytes ? fmtBytes(b.outputBytes) : ''}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="transcript-copy-step"
                  onClick={() => void copyStep(b)}
                  className="text-xs text-redlog-text-faint hover:text-redlog-text font-mono shrink-0"
                  title={t('transcript.copyStep')}
                  aria-label={t('transcript.copyStep')}
                >
                  <Copy size={16} strokeWidth={1.5} aria-hidden />
                </button>
                {onOpenInTimeline && (
                  <button
                    data-testid="transcript-open-timeline"
                    onClick={() => onOpenInTimeline(b.id, b.ts)}
                    className="text-xs text-redlog-text-faint hover:text-cyan-400 font-mono shrink-0"
                    title={t('transcript.openInTimeline')}
                    aria-label={t('transcript.openInTimeline')}
                  >
                    <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden />
                  </button>
                )}
              </div>
              {(!thinking || revealed) && <pre
                className={`px-2.5 py-1.5 text-xs font-mono break-all ${thinking ? 'text-redlog-text-dim' : 'text-redlog-text'} ${
                  !revealed && folds
                    ? 'whitespace-nowrap overflow-hidden text-ellipsis cursor-pointer'
                    : 'whitespace-pre-wrap'
                }`}
                onClick={!revealed && folds ? () => setExpanded((p) => new Set(p).add(openKey)) : undefined}
                title={!revealed && folds ? t('transcript.expand') : undefined}
              >
                {!revealed && folds
                  ? (b.kind === 'agent-tool' ? b.input.replace(/\n\s*/g, ' ') : b.input.split('\n')[0]).slice(0, 200)
                  : b.input}
              </pre>}
              {revealed && !!b.fields?.length && (
                <dl data-testid="transcript-tool-fields" className="mx-2.5 mb-2 space-y-1">
                  {b.fields.map((field) => (
                    <div key={field.key} className="min-w-0">
                      <dt className="text-xs text-redlog-text-faint font-mono">{field.key}</dt>
                      <dd><pre className="text-xs text-redlog-text-dim font-mono whitespace-pre-wrap break-all max-h-60 overflow-y-auto">{field.value}</pre></dd>
                    </div>
                  ))}
                </dl>
              )}
              {revealed && !!b.evidence?.length && (
                <ul data-testid="transcript-evidence" aria-label={t('transcript.provenance.captured')} className="mx-2.5 mb-2 space-y-1">
                  {b.evidence.map((ev) => (
                    <li key={ev.eventId} className="flex min-w-0 items-center gap-2 text-xs text-redlog-text-dim">
                      <span className="font-mono tabular-nums shrink-0">{formatTime(ev.timestamp, { seconds: true })}</span>
                      <span className="min-w-0 flex-1 truncate font-mono" title={ev.command}>{ev.command ? `$ ${ev.command}` : ev.subtype}</span>
                      {onOpenInTimeline && <Button size="compact" level="quiet" type="button" onClick={() => onOpenInTimeline(ev.eventId, ev.timestamp)}>{t('transcript.openInTimeline')}</Button>}
                    </li>
                  ))}
                </ul>
              )}
              {revealed && b.causedBy && (
                <p data-testid="transcript-caused-by" className="mx-2.5 mb-2 text-xs text-redlog-text-dim break-all">
                  {t('transcript.provenance.causedBy', { tool: b.causedBy })}
                </p>
              )}
              {!revealed && b.kind === 'shell' && b.output && (
                <pre data-testid="transcript-output-preview" className="mx-2.5 mb-2 text-xs text-redlog-text-dim font-mono truncate">
                  {matchAt >= 0 ? preview : b.output.slice(0, 512).split(/\r?\n/, 1)[0].slice(0, 160)}
                </pre>
              )}
              {!revealed && !b.output && b.outputNote === 'recorded' && (
                <p className="mx-2.5 mb-2 text-xs text-redlog-text-dim">{t('transcript.note.recorded', { size: fmtBytes(b.outputBytes ?? 0) })}</p>
              )}
              {revealed && !readerOpen && !!b.stream?.lostBytes && (
                <p className="mx-2.5 mb-2 text-xs text-redlog-warn">{t('timeline.detail.lateLost', { bytes: `${b.stream.lostBytes.toLocaleString()} B` })}</p>
              )}
              {revealed && !readerOpen && displayBody && (
                <pre className="mx-2.5 mb-2 px-2 py-1.5 bg-redlog-surface/60 rounded border border-redlog-border/60 text-xs text-redlog-text-dim font-mono whitespace-pre-wrap break-all max-h-96 overflow-y-auto">
                  {displayBody}
                  {big && !fullyExpanded && (
                    <button
                      onClick={() => setExpanded((p) => new Set(p).add(`${b.id}:full`))}
                      className="block mt-2 text-xs text-cyan-500 hover:text-cyan-400"
                    >
                      {t('transcript.showAll', { size: fmtBytes(b.outputBytes ?? b.output?.length ?? 0) })}
                    </button>
                  )}
                </pre>
              )}
              {(revealed || outputUnavailable) && !b.output && b.outputNote && (
                <p className={`mx-2.5 mb-2 px-2 py-1 text-xs font-mono rounded border ${
                  b.outputNote === 'recorded'
                    ? 'text-redlog-safe/80 border-redlog-safe/30 bg-redlog-safe/12'
                    : b.outputNote === 'pending'
                      ? 'text-redlog-warn/80 border-redlog-warn/30 bg-redlog-warn/12'
                      : b.outputNote === 'interrupted'
                        ? 'text-redlog-warn/80 border-redlog-warn/30 bg-redlog-warn/12'
                        : 'text-redlog-warn/80 border-redlog-warn/30 bg-redlog-warn/12'
                }`}>
                  {t(SHARED_OUTPUT_NOTES.has(b.outputNote) ? OUTPUT_NOTE_KEY[b.outputNote as CommandOutputState]! : `transcript.note.${b.outputNote}`, { size: fmtBytes(b.outputBytes ?? 0) })}
                </p>
              )}
              {savedSource && !outputUnavailable && (!thinking || revealed) && (big || b.outputNote === 'recorded' || reading) && <div className="px-2.5 pb-2 min-w-0">
                <Button size="compact" level="quiet" aria-expanded={readerOpen}
                  onClick={() => setExpanded(prev => {
                    const next = new Set(prev)
                    if (readerOpen) next.delete(`${b.id}:reader`); else next.add(`${b.id}:reader`)
                    return next
                  })}>{t('content.savedContent')}</Button>
                <div hidden={!readerOpen}>
                  {readerOpen && <EventContentReader active={active} projectId={savedSource.engagementId!} eventId={savedSource.id} agentSource={isAgentEvent(savedSource)} {...commandReaderProps(savedSource)} />}
                </div>
              </div>}
            </div>
          )
  }
}
