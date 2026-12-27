import path from 'path'
import type { IpcContext } from './types'
import { getProjectDir as getProjectPath } from '../../core/project-manager'
import { queryEventById } from '../../core/db/events'
import { queryBuiltinTerminalSessionStart, queryBuiltinTerminalSessions } from '../../core/db/events'
import { getProjectDir, viewFiles } from '../../core/db/index'
import { readCastRange, readCastSlice, type CastSlice } from '../../core/cast-slice'
import { castIndexStatus, searchCasts, backfillCastIndex, readIndexedCastRange } from '../../core/cast-index'
import {
  spawnTerminal, writeTerminal, resizeTerminal, killTerminal, listTerminals,
  discoverShells, cachedShells, ackTerminal
} from '../terminal-manager'
import { resolveContainedFile } from '../../core/contained-file'
import { isBuiltinTerminalRecording } from '../../core/ingest/builtin-terminal'
import type { GatedIpc } from './gate'

/** A recording named by event data or a search hit, as a real file inside the
 *  open project's casts/ — never a link out of it (contained-file.ts). In a
 *  bundle view, the one `casts/<basename>` entry the verified manifest lists,
 *  with every part's bytes checked against the manifest (#315 B3). */
const projectCast = (castPath: string | undefined): string | null =>
  castPath ? resolveContainedFile(path.join(getProjectDir(), 'casts'), castPath) : null

/** The recording's slice; undefined when there is no recording to read. In a
 *  bundle view the parts are opened and checked once (ViewFiles.openCast) and
 *  read through those handles only. */
async function readRecording(castPath: string | undefined, startMs: number, endMs: number): Promise<CastSlice | null | undefined> {
  const files = viewFiles()
  if (files) {
    const cast = await files.openCast(castPath)
    if (!cast) return undefined
    try { return await readCastSlice(cast.parts[0].file, startMs, endMs, undefined, cast.parts) } finally { await cast.close() }
  }
  const castFile = projectCast(castPath)
  return castFile ? readCastSlice(castFile, startMs, endMs) : undefined
}

export function registerTerminalIpc(ipc: GatedIpc, ctx: IpcContext): void {
  ipc.handle('terminal:spawn', (_e, id: string, cols: number, rows: number, shellId?: string) =>
    spawnTerminal(id, cols, rows, shellId))
  // Async on purpose: discovery shells out to `wsl -l -v`, and the pane that
  // is about to open must not wait on the main thread for it (#100).
  ipc.handle('terminal:shells', async () => {
    const cached = cachedShells()
    return cached.length > 0 ? cached : await discoverShells()
  })
  ipc.on('terminal:write', (_e, id: string, data: string) => writeTerminal(id, data))
  ipc.on('terminal:resize', (_e, id: string, cols: number, rows: number) => resizeTerminal(id, cols, rows))
  ipc.on('terminal:kill', (_e, id: string) => killTerminal(id))
  ipc.on('terminal:ack', (_e, id: string, chars: number) => ackTerminal(id, chars))
  ipc.handle('terminal:list', () => listTerminals())

  // Replay a command_end event by slicing its session's .cast file — see
  // api-server /api/terminal/replay for the logic; this IPC surface just
  // forwards to the same function so the UI doesn't need a token round-trip.
  ipc.handle('terminal:replay', async (_e, eventId: string) => {
    try {
      const target = queryEventById(eventId)
      if (!target) return { ok: false, error: 'event not found' }
      const td = target.data as Record<string, unknown>
      const tid = td.terminalId as string | undefined
      if (target.agentType !== 'shell' || td.subtype !== 'command_end' || td.source !== 'builtin-terminal' || !tid) {
        return { ok: false, error: 'not a builtin-terminal command_end event' }
      }
      const sess = typeof td.recordingId === 'string' ? queryBuiltinTerminalSessionStart(td.recordingId) : null
      const castPath = sess?.data?.castPath as string | undefined
      const duration = Number(td.duration_sec ?? 0) * 1000
      const startMs = target.timestamp - Math.max(duration, 100)
      const slice = await readRecording(castPath, startMs, target.timestamp)
      if (slice === undefined) return { ok: false, error: 'no cast file for this recording' }
      if (!slice) return { ok: false, error: 'failed to read cast file' }
      return { ok: true, command: td.command, exitCode: td.exit_code, durationSec: td.duration_sec, text: slice.text, bytes: slice.bytes, truncated: slice.truncated }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  // Session-level replay: given a session_start or session_end event, walk
  // the ENTIRE .cast file for that terminal. Used when the operator ssh'd
  // into a remote host and needs to see everything that scrolled by after
  // that — command_end alone only exposes the local `ssh` line.
  ipc.handle('terminal:replaySession', async (_e, eventId: string) => {
    try {
      const target = queryEventById(eventId)
      if (!target) return { ok: false, error: 'event not found' }
      const td = target.data as Record<string, unknown>
      const tid = td.terminalId as string | undefined
      const subtype = td.subtype
      if (target.agentType !== 'shell' || (subtype !== 'session_start' && subtype !== 'session_end') || !isBuiltinTerminalRecording(td) || !tid) {
        return { ok: false, error: 'not a builtin-terminal session event' }
      }
      const castPath = typeof td.castPath === 'string' ? td.castPath : undefined
      // Slice from 0 to a far future — readCastSlice bounds against the file
      // itself. text captures the whole session, ANSI-stripped.
      const slice = await readRecording(castPath, 0, Number.MAX_SAFE_INTEGER)
      if (slice === undefined) return { ok: false, error: 'no cast file for this recording' }
      if (!slice) return { ok: false, error: 'failed to read cast file' }
      // events carries the raw asciinema frames ([relSec, 'o', bytes]) so the
      // renderer can drive a proper scrubber/player. text is kept for the
      // fallback pre-tag view and copy-to-clipboard flows.
      return { ok: true, castPath, text: slice.text, bytes: slice.bytes, truncated: slice.truncated, events: slice.events }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  // Replay by wall-clock timestamp: find the terminal session that was active
  // at the given moment and return its full cast + the relative seek offset.
  // Used by Marker → replay jump (the marker knows WHEN, not WHICH session).
  ipc.handle('terminal:replayAtTime', async (_e, atMs: number) => {
    try {
      const sessions = queryBuiltinTerminalSessions()
      // Find the session whose start <= atMs and (end >= atMs or no end yet).
      const starts = sessions
        .filter((ev) => ev.data?.subtype === 'session_start')
        .sort((a, b) => b.timestamp - a.timestamp)
      let castPath: string | undefined
      let castStartMs = 0
      for (const s of starts) {
        if (s.timestamp > atMs) continue
        const tid = s.data?.terminalId as string | undefined
        if (!tid) continue
        const end = sessions.find((ev) => ev.data?.subtype === 'session_end' && Array.isArray(ev.data._causes) && ev.data._causes.includes(s.id))
        if (end && end.timestamp < atMs) continue
        castPath = (s.data?.castPath ?? end?.data?.castPath) as string | undefined
        if (castPath) break
      }
      const slice = await readRecording(castPath, 0, Number.MAX_SAFE_INTEGER)
      if (slice === undefined) return { ok: false, error: 'no active session at this time' }
      if (!slice) return { ok: false, error: 'failed to read cast file' }
      const seekMs = Math.max(0, atMs - slice.castStartMs)
      return { ok: true, events: slice.events, truncated: slice.truncated, seekMs }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  // --- Cast search / index ---
  // Full-text search over terminal recordings (docs/design/DESIGN-core-and-capture.md
  // §2.4). Separate from events:search because the two answer different
  // questions and have different completeness: an event either exists or does
  // not, whereas a recording may be on disk and not yet indexed. `casts:status`
  // exists so the UI can say which of those it is, rather than returning zero
  // hits and letting the operator conclude the bytes are missing.
  ipc.handle('casts:search', async (_e, query: string, limit?: number) => {
    const project=ctx.getActiveProject()
    if (!project) return []
    const dir=getProjectPath(project)
    await backfillCastIndex(dir)
    if(ctx.getActiveProject()?.id!==project.id)throw new Error('Recording search project changed')
    return searchCasts(query, limit,dir)
  })
  ipc.handle('casts:status', async () => {
    if (!ctx.getActiveProject()) return { total: 0, indexed: 0, pending: 0 }
    return castIndexStatus()
  })
  ipc.handle('casts:readRange', async (_e, castRel: string, off: number, len: number, version?:string) => {
    const project = ctx.getActiveProject()
    if (!project) return null
    // castRel comes from a search hit, but the hit came from a DB the renderer
    // can reach — so re-derive the path from the project root and refuse
    // anything that escapes it, the same guard the api-server applies to
    // castPath out of event data.
    // Real file, not a link out of casts/ (contained-file.ts).
    const full = resolveContainedFile(path.join(getProjectPath(project), 'casts'), castRel)
    if (!full) return null
    if(version)return readIndexedCastRange(castRel,off,len,version,getProjectPath(project))
    return readCastRange(full, off, len)
  })
}
