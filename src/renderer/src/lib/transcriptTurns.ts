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
 *  `is_sidechain`: a turn of a subagent's own reasoning thread. */
export interface BlockSession {
  agent: string
  id: string
  subagent: boolean
}

export interface GroupableBlock {
  id: string
  ts: number
  kind: string
  turn?: 'user' | 'assistant' | 'thinking'
  session?: BlockSession
}

/** The kinds the commands mode keeps: a command or request and what came back. */
const COMMAND_KINDS: ReadonlySet<string> = new Set(['agent-tool', 'shell', 'http'])

export function filterForMode<B extends GroupableBlock>(blocks: B[], mode: TranscriptMode): B[] {
  if (mode === 'full') return blocks
  if (mode === 'commands') return blocks.filter((b) => COMMAND_KINDS.has(b.kind))
  return blocks.filter((b) => b.turn !== 'thinking')
}

export type TranscriptEntry<B> =
  | { type: 'block'; block: B }
  /** A user prompt and everything after it in the same session until the
   *  next prompt. `blocks[0]` is the prompt. */
  | { type: 'turn'; id: string; blocks: B[] }
  | { type: 'session'; key: string; session: BlockSession; entries: TranscriptEntry<B>[] }

const sessionKey = (s: BlockSession): string => `${s.agent}\u0000${s.id}\u0000${s.subagent ? 'sub' : 'main'}`
const mainKey = (s: BlockSession): string => sessionKey({ ...s, subagent: false })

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
 * turns. A subagent's rows (`is_sidechain`) form their own group. It sits
 * inside its parent session when the rows name that session, and at the top
 * level otherwise. The rows do not name the tool call that spawned a
 * subagent, so a subagent is never placed under one.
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
  const groups = new Map<string, TranscriptEntry<B> & { type: 'session' }>()
  for (const [key, { session, blocks: rows }] of bySession) {
    groups.set(key, { type: 'session', key, session, entries: intoTurns(rows, opts.turns) })
  }
  const hasSubagent = [...groups.values()].some((g) => g.session.subagent)
  if (groups.size <= 1 && !hasSubagent) {
    const only = [...groups.values()][0]
    return merge(only ? only.entries : [], loose.map((block) => ({ type: 'block' as const, block })))
  }
  const top: TranscriptEntry<B>[] = loose.map((block) => ({ type: 'block' as const, block }))
  for (const group of groups.values()) {
    if (group.session.subagent) {
      const parent = groups.get(mainKey(group.session))
      if (parent) { parent.entries = merge(parent.entries, [group]); continue }
    }
    top.push(group)
  }
  return top.sort((a, b) => firstTs(a) - firstTs(b))
}

function merge<B extends GroupableBlock>(a: TranscriptEntry<B>[], b: TranscriptEntry<B>[]): TranscriptEntry<B>[] {
  return b.length === 0 ? a : [...a, ...b].sort((x, y) => firstTs(x) - firstTs(y))
}

/** Newest first reverses the list and each session's entries. A turn still
 *  reads top down: prompt, thinking, tool calls, reply. */
export function orderEntries<B extends GroupableBlock>(entries: TranscriptEntry<B>[], newestFirst: boolean): TranscriptEntry<B>[] {
  if (!newestFirst) return entries
  return [...entries].reverse().map((entry) => entry.type === 'session' ? { ...entry, entries: orderEntries(entry.entries, true) } : entry)
}
