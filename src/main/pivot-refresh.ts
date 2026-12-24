import type { RedLogEvent } from '../core/db/events'
import { kindTagOf } from '../core/kinds/tag'
import { tunnelsInCommand } from '../core/tunnel-command'

/** What the last active-pivot answer was, and for which project. */
export interface LastPivotAnswer { projectId: string | null; count: number }

// The HUD's relay-node list is read back from the database (see
// active-pivots.ts): the recent command starts that name a tunnel program and
// the ends of those commands. It used to be recomputed on every shell
// command_end, because one of them may be the end of a foreground tunnel. With
// nothing on the list that is a query for nothing, and it ran once per command
// for the whole of a recording: in a soak of one command every 400 ms it was
// two thirds of the main process's growth (#290).
//
// Only a command_start whose line opens a tunnel can put a node on the list.
// A command_end can only take one off, so with nothing on the list it cannot
// change the answer, unless the answer belongs to another project or was never
// computed.
export function pivotsMayChange(event: Pick<RedLogEvent, 'agentType' | 'data'>, last: LastPivotAnswer | null, projectId: string | null): boolean {
  const data = (event.data ?? {}) as Record<string, unknown>
  const kind = kindTagOf(event.agentType, data)
  if (kind === 'shell:command_start') return tunnelsInCommand(data.command, data.shell).length > 0
  if (kind !== 'shell:command_end') return false
  return last === null || last.projectId !== projectId || last.count > 0
}
