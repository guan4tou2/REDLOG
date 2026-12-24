// #15: how the AI reading is grouped and how much of it is shown.
//
// Plain TS over the transcript's blocks, so the rules are tested without
// rendering TranscriptView. Display only: nothing here reaches an export.

import { useCallback, useEffect, useRef, useState } from 'react'

/** Hide thinking (the default), commands and their output only, or everything. */
export type TranscriptMode = 'conversation' | 'commands' | 'full'
export const TRANSCRIPT_MODES: readonly TranscriptMode[] = ['conversation', 'commands', 'full']

/** Stored per project as `${TRANSCRIPT_MODE_KEY}:${projectId}`, as the
 *  Timeline's mode is (lib/timelineViewStore.ts). */
export const TRANSCRIPT_MODE_KEY = 'redlog-transcript-mode'

/** Anything unreadable or unknown falls back to the default. */
export function parseTranscriptMode(raw: string | null): TranscriptMode {
  return raw === 'commands' || raw === 'full' ? raw : 'conversation'
}

/**
 * The mode, remembered per project. Until the project id is known the
 * default shows; a choice made before then is saved under the project once it
 * is known, rather than replaced by what was stored.
 */
export function useTranscriptMode(): [TranscriptMode, (mode: TranscriptMode) => void] {
  const [mode, setModeState] = useState<TranscriptMode>('conversation')
  const keyRef = useRef<string | null>(null)
  const chosenRef = useRef<TranscriptMode | null>(null)
  useEffect(() => {
    let live = true
    const settle = (projectId: string): void => {
      if (!live) return
      const key = `${TRANSCRIPT_MODE_KEY}:${projectId}`
      keyRef.current = key
      try {
        if (chosenRef.current) localStorage.setItem(key, chosenRef.current)
        else setModeState(parseTranscriptMode(localStorage.getItem(key)))
      } catch { /* storage unavailable: the default stays */ }
    }
    Promise.resolve()
      .then(() => window.redlog.project.active())
      .then((p: { id?: string } | null) => settle(p?.id ?? '__global__'))
      .catch(() => settle('__global__'))
    return () => { live = false }
  }, [])
  const setMode = useCallback((next: TranscriptMode): void => {
    chosenRef.current = next
    setModeState(next)
    if (keyRef.current) try { localStorage.setItem(keyRef.current, next) } catch { /* a convenience only */ }
  }, [])
  return [mode, setMode]
}

/** The agent session a block came from. `subagent` is the row's
 *  `is_sidechain`: a turn of a subagent's own reasoning thread. The other
 *  fields are what a subagent row records about where it came from, when it
 *  records it: `agent_id`, `parent_session_id` and `parent_tool_use_id`. */
export interface BlockSession {
  agent: string
  id: string
  subagent: boolean
  agentId?: string
  parentSessionId?: string
  parentToolUseId?: string
}

export interface GroupableBlock {
  id: string
  ts: number
  kind: string
  turn?: 'user' | 'assistant' | 'thinking'
  session?: BlockSession
  /** A tool call's `tool_use_id`. */
  toolUseId?: string
  /** The subagent a tool call started, from its result's `spawned_agent_id`. */
  spawnedAgentId?: string
}

type SessionEntry<B> = { type: 'session'; key: string; session: BlockSession; entries: TranscriptEntry<B>[] }

/** The kinds the commands mode keeps: a command or request and what came back. */
const COMMAND_KINDS: ReadonlySet<string> = new Set(['agent-tool', 'shell', 'http'])

export function filterForMode<B extends GroupableBlock>(blocks: B[], mode: TranscriptMode): B[] {
  if (mode === 'full') return blocks
  if (mode === 'commands') return blocks.filter((b) => COMMAND_KINDS.has(b.kind))
  return blocks.filter((b) => b.turn !== 'thinking')
}

/** `spawned` holds, by block id, the subagent groups a tool call started. */
export type TranscriptEntry<B> =
  | { type: 'block'; block: B; spawned?: Record<string, SessionEntry<B>[]> }
  /** A user prompt and everything after it in the same session until the
   *  next prompt. `blocks[0]` is the prompt. */
  | { type: 'turn'; id: string; blocks: B[]; spawned?: Record<string, SessionEntry<B>[]> }
  | SessionEntry<B>

const sessionKey = (s: BlockSession): string => `${s.agent}\u0000${s.id}\u0000${s.subagent ? 'sub' : 'main'}`
const mainKey = (s: BlockSession): string => sessionKey({ agent: s.agent, id: s.parentSessionId ?? s.id, subagent: false })

function firstTs<B extends GroupableBlock>(entry: TranscriptEntry<B>): number {
  if (entry.type === 'block') return entry.block.ts
  if (entry.type === 'turn') return entry.blocks[0].ts
  return entry.entries.length ? firstTs(entry.entries[0]) : 0
}

function intoTurns<B extends GroupableBlock>(blocks: B[], turns: boolean): TranscriptEntry<B>[] {
  const out: TranscriptEntry<B>[] = []
  let current: { type: 'turn'; id: string; blocks: B[] } | null = null
  for (const block of blocks) {
    if (turns && block.turn === 'user') {
      current = { type: 'turn', id: block.id, blocks: [block] }
      out.push(current)
    } else if (current) current.blocks.push(block)
    // Before the first prompt there is no turn to put it in.
    else out.push({ type: 'block', block })
  }
  return out
}

/**
 * Group blocks (oldest first) by agent session, and inside a session into
 * turns. A subagent's rows (`is_sidechain`) form their own group, placed by
 * the first of these that holds:
 *
 * 1. Under the tool call that started it. The link is the rows'
 *    `parent_tool_use_id`, or the agent id that the tool call's result names
 *    (`spawned_agent_id`). The tool call must be among the loaded blocks.
 * 2. Inside its parent session: the session its rows' `parent_session_id`
 *    names, or the session with the rows' own `session_id`.
 * 3. At the top level.
 *
 * Nothing is matched by text, so a subagent without a recorded link is never
 * placed under a tool call.
 *
 * Session groups are only drawn when there is more than one, or a subagent:
 * a single session is the whole list and needs no heading.
 *
 * Every level comes back oldest first.
 */
export function groupTranscript<B extends GroupableBlock>(blocks: B[], opts: { turns: boolean }): TranscriptEntry<B>[] {
  const bySession = new Map<string, { session: BlockSession; blocks: B[] }>()
  const loose: B[] = []
  for (const block of blocks) {
    if (!block.session) { loose.push(block); continue }
    const key = sessionKey(block.session)
    const group = bySession.get(key) ?? { session: block.session, blocks: [] }
    group.blocks.push(block)
    bySession.set(key, group)
  }
  const groups = new Map<string, SessionEntry<B>>()
  const toolAt = new Map<string, { key: string; block: B }>()
  const toolOfAgent = new Map<string, string>()
  const linkOf = new Map<string, string>()
  const spawnAt = new Map<string, { key: string; block: B }>()
  for (const [key, { session, blocks: rows }] of bySession) {
    // The link fields can be missing from a group's first rows, so the
    // group takes them from any of its rows.
    const parentSessionId = rows.find((b) => b.session?.parentSessionId)?.session?.parentSessionId
    const parentToolUseId = rows.find((b) => b.session?.parentToolUseId)?.session?.parentToolUseId
    const agentId = rows.find((b) => b.session?.agentId)?.session?.agentId
    const merged: BlockSession = { ...session, ...(agentId ? { agentId } : {}), ...(parentSessionId ? { parentSessionId } : {}), ...(parentToolUseId ? { parentToolUseId } : {}) }
    groups.set(key, { type: 'session', key, session: merged, entries: intoTurns(rows, opts.turns) })
    for (const b of rows) {
      if (b.kind !== 'agent-tool' || !b.toolUseId) continue
      toolAt.set(`${session.agent}\u0000${b.toolUseId}`, { key, block: b })
      if (b.spawnedAgentId) toolOfAgent.set(`${session.agent}\u0000${b.spawnedAgentId}`, b.toolUseId)
    }
  }
  const hasSubagent = [...groups.values()].some((g) => g.session.subagent)
  if (groups.size <= 1 && !hasSubagent) {
    const only = [...groups.values()][0]
    return merge(only ? only.entries : [], loose.map((block) => ({ type: 'block' as const, block })))
  }
  // Which group each subagent's spawning tool call sits in.
  for (const [key, group] of groups) {
    const s = group.session
    if (!s.subagent) continue
    const toolUseId = s.parentToolUseId ?? (s.agentId ? toolOfAgent.get(`${s.agent}\u0000${s.agentId}`) : undefined)
    const at = toolUseId ? toolAt.get(`${s.agent}\u0000${toolUseId}`) : undefined
    if (at && at.key !== key) { linkOf.set(key, at.key); spawnAt.set(key, at) }
  }
  // A chain of links that comes back to where it started is not followed.
  const inCycle = (start: string): boolean => {
    const seen = new Set<string>([start])
    for (let k = linkOf.get(start); k !== undefined; k = linkOf.get(k)) {
      if (seen.has(k)) return true
      seen.add(k)
    }
    return false
  }
  const top: TranscriptEntry<B>[] = loose.map((block) => ({ type: 'block' as const, block }))
  for (const [key, group] of groups) {
    if (group.session.subagent) {
      const at = inCycle(key) ? undefined : spawnAt.get(key)
      const host = at ? findHost(groups.get(at.key)!.entries, at.block.id) : undefined
      if (at && host) {
        const spawned = host.spawned ?? {}
        spawned[at.block.id] = [...(spawned[at.block.id] ?? []), group].sort((x, y) => firstTs(x) - firstTs(y))
        host.spawned = spawned
        continue
      }
      const parent = groups.get(mainKey(group.session))
      if (parent) { parent.entries = merge(parent.entries, [group]); continue }
    }
    top.push(group)
  }
  return top.sort((a, b) => firstTs(a) - firstTs(b))
}

/** The turn or block entry that holds block `id`, at this level. */
function findHost<B extends GroupableBlock>(entries: TranscriptEntry<B>[], id: string): (TranscriptEntry<B> & { type: 'turn' | 'block' }) | undefined {
  for (const e of entries) {
    if (e.type === 'block' && e.block.id === id) return e
    if (e.type === 'turn' && e.blocks.some((b) => b.id === id)) return e
  }
  return undefined
}

function merge<B extends GroupableBlock>(a: TranscriptEntry<B>[], b: TranscriptEntry<B>[]): TranscriptEntry<B>[] {
  return b.length === 0 ? a : [...a, ...b].sort((x, y) => firstTs(x) - firstTs(y))
}

/** Newest first reverses the list and each session's entries. A turn still
 *  reads top down: prompt, thinking, tool calls, reply. */
export function orderEntries<B extends GroupableBlock>(entries: TranscriptEntry<B>[], newestFirst: boolean): TranscriptEntry<B>[] {
  if (!newestFirst) return entries
  return [...entries].reverse().map((entry) => {
    if (entry.type === 'session') return { ...entry, entries: orderEntries(entry.entries, true) }
    if (!entry.spawned) return entry
    // A subagent under a tool call reads like a session: newest first inside.
    const spawned = Object.fromEntries(Object.entries(entry.spawned).map(([id, list]) =>
      [id, [...list].reverse().map((g) => ({ ...g, entries: orderEntries(g.entries, true) }))]))
    return { ...entry, spawned }
  })
}
