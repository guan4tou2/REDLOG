import { queryCommandEnds, queryCommandStartsMentioning } from '../core/db/events'
import { operationPairKey } from '../core/operation-pair-key'
import { TUNNEL_PROGRAM_WORDS, tunnelsInCommand } from '../core/tunnel-command'

/** A relay node for the HUD and the dashboard: a tunnel a recent command
 *  opened (#176, decision 2026-12-25 §1). `via` is the host it goes through as
 *  typed, else where it listens, else the option as written. `end` says why
 *  it is still listed: `running`, no end row has been seen for the command;
 *  `background`, the tool was told to keep running after the command returned
 *  (`ssh -f`, `sshuttle -D`, a POSIX `&`), so its end is not recorded. */
export interface ActivePivot { via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }

// Read from the shell's command rows, the same reading the Timeline draws
// (src/core/tunnel-command.ts): nothing is stored for it. The legacy `pivot`
// rows of older projects are not read here; the Timeline still shows them.
//
// A tunnel is listed from the command that opened it until one of:
//   1. its command_end, for a tool that ran in the foreground: the shell
//      writes that row when the ssh/chisel process exits, so a Ctrl-C'd SOCKS
//      tunnel leaves the list at once. A backgrounded tool's command returns at
//      once while the tunnel lives on, so its end row says nothing about it.
//   2. 30 minutes after the command started: the fallback for a backgrounded
//      tunnel, whose end RedLog cannot see, and for a start whose end row never
//      came or carries no command_id to pair it by.
// (PID liveness isn't viable: command_start fires before the process exists,
// the hook's pid is the shell's $$, and -fN self-daemonizes.)
const PIVOT_ACTIVE_WINDOW_MS = 30 * 60 * 1000
const PIVOT_LIST_CAP = 5
// Command starts naming a tunnel program, newest first. queryCommandEnds pairs
// at most 100 commands at once.
const CANDIDATE_STARTS = 100

export function readActivePivots(now = Date.now()): ActivePivot[] {
  const opened = queryCommandStartsMentioning(TUNNEL_PROGRAM_WORDS, now - PIVOT_ACTIVE_WINDOW_MS, CANDIDATE_STARTS)
    .map((row) => ({ row, facts: tunnelsInCommand(row.data.command, row.data.shell) }))
    .filter(({ facts }) => facts.length > 0)
  if (opened.length === 0) return []
  const foreground = opened.filter(({ facts }) => !facts.some((f) => f.background))
  const ids = foreground.map(({ row }) => row.data.command_id).filter((id): id is string => typeof id === 'string' && id !== '')
  const ended = new Set(queryCommandEnds(ids).map((end) => operationPairKey(end)).filter((k): k is string => k !== null))
  const seen = new Set<string>()
  const out: ActivePivot[] = []
  for (const { row, facts } of opened) {
    const background = facts.some((f) => f.background)
    if (!background) {
      const key = operationPairKey(row)
      if (key !== null && ended.has(key)) continue
    }
    for (const fact of facts) {
      const via = fact.via ?? fact.listen ?? fact.spec
      if (seen.has(via)) continue
      seen.add(via)
      out.push({
        via, tool: fact.tool, ts: row.timestamp, end: background ? 'background' : 'running',
        ...(fact.kind === 'routes' && fact.target ? { route: fact.target } : {})
      })
      if (out.length >= PIVOT_LIST_CAP) return out
    }
  }
  return out
}
