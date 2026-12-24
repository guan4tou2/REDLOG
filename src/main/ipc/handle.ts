import type { IpcMain } from 'electron'
import { PROJECT_CHANGED, type ProjectChanged } from '../../core/ipc-outcome'
import type { IpcContext } from './types'

/**
 * #179: one wrapper for the IPC handlers that belong to the open project.
 *
 * Before this, each handler guarded a project change in its own way: one threw
 * "…project changed; reopen the query", one returned `null`, one `false`, one
 * `{ ok: false, error: 'project-changed' }`. The renderer could not tell a
 * stale request from a refusal, and every new handler picked again.
 *
 * `handle` does the three things in one place, in this order:
 *
 * 1. Project. With `needsProject`, the call is refused unless a project is
 *    open, and — when `claimedProject` names the project the renderer meant —
 *    unless that is the open one.
 * 2. Arguments. `validate` turns the raw arguments into the typed ones, or
 *    refuses with the channel's own `invalid` answer.
 * 3. Result. A handler that awaits is checked again when it settles: an answer
 *    computed for a project that is no longer open is not returned.
 *
 * Every refusal in steps 1 and 3 is `PROJECT_CHANGED` (core/ipc-outcome.ts),
 * and the channel's return type says so: `R | ProjectChanged`. A handler that
 * writes after an await asks `call.isCurrent()` before it writes and passes
 * `recheck: false`, so a write that landed is not reported as refused.
 *
 * Other errors are not caught: a handler that throws rejects the renderer's
 * promise as it did before.
 */

/** Which project is open, as the handlers see it: the engagement id, or null
 *  when none is open. The id is what the renderer sends back, so it is what a
 *  claim is compared with. */
export interface ProjectGate {
  openProjectId(): string | null
}

/** The open project the call was accepted for. */
export interface ProjectCall {
  readonly projectId: string
  /** Whether that project is still the open one. */
  isCurrent(): boolean
}

interface Validation<Args extends unknown[], R> {
  /** The typed arguments, or null to refuse the call. */
  validate: (args: unknown[]) => Args | null
  /** The answer to a refused call: the channel's own, so a renderer that
   *  already reads it does not change. */
  invalid: R
}

type Unvalidated = { validate?: undefined; invalid?: undefined }

type ProjectHandlerOptions<Args extends unknown[], R> = {
  needsProject: true
  gate: ProjectGate
  /** The project id the arguments name. A call whose claim is not the open
   *  project's id is refused. Read defensively: the arguments are not yet
   *  validated. */
  claimedProject?: (args: unknown[]) => unknown
  /** Default true. False for a handler that writes after an await. */
  recheck?: boolean
} & (Validation<Args, R> | Unvalidated)

type PlainHandlerOptions<Args extends unknown[], R> = { needsProject: false } & (Validation<Args, R> | Unvalidated)

/** The gate the extracted handler modules share, read from their context. */
export function projectGate(ctx: Pick<IpcContext, 'getActiveProject' | 'getCurrentEngagementId'>): ProjectGate {
  return { openProjectId: () => (ctx.getActiveProject() ? ctx.getCurrentEngagementId() : null) }
}

export function handle<Args extends unknown[], R>(
  ipcMain: Pick<IpcMain, 'handle'>, channel: string,
  options: ProjectHandlerOptions<Args, R>,
  fn: (call: ProjectCall, ...args: Args) => R | Promise<R>
): void
export function handle<Args extends unknown[], R>(
  ipcMain: Pick<IpcMain, 'handle'>, channel: string,
  options: PlainHandlerOptions<Args, R>,
  fn: (...args: Args) => R | Promise<R>
): void
export function handle<Args extends unknown[], R>(
  ipcMain: Pick<IpcMain, 'handle'>, channel: string,
  options: ProjectHandlerOptions<Args, R> | PlainHandlerOptions<Args, R>,
  fn: (...args: never[]) => R | Promise<R>
): void {
  const run = fn as (...args: unknown[]) => R | Promise<R>
  ipcMain.handle(channel, (_event, ...raw: unknown[]): R | ProjectChanged | Promise<R | ProjectChanged> => {
    if (!options.needsProject) {
      const args = options.validate ? options.validate(raw) : raw
      return args === null ? options.invalid as R : run(...args)
    }
    const { gate } = options
    const projectId = gate.openProjectId()
    if (projectId === null) return PROJECT_CHANGED
    if (options.claimedProject && options.claimedProject(raw) !== projectId) return PROJECT_CHANGED
    const args = options.validate ? options.validate(raw) : raw
    if (args === null) return options.invalid as R
    const call: ProjectCall = { projectId, isCurrent: () => gate.openProjectId() === projectId }
    const result = run(call, ...args)
    if (!(result instanceof Promise) || options.recheck === false) return result
    return result.then((value) => (call.isCurrent() ? value : PROJECT_CHANGED))
  })
}
