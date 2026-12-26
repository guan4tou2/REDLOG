import { ipcMain, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { viewPolicyOf } from './view-policy'

/**
 * #315 gap 3: the one choke point between the renderer and main.
 *
 * This is the only file that holds Electron's `ipcMain`. `index.ts` builds one
 * `GatedIpc` with `gateMainIpc(…)` and passes it to every
 * `register*Ipc` in place of `ipcMain`, whose parameter type is `GatedIpc`: a
 * register function cannot reach the real one
 * (test/ipc-gate-ratchet.test.ts keeps it that way).
 *
 * Every registration names a channel in `IPC_VIEW_POLICY` (view-policy.ts), and
 * every call is checked against it before the handler runs:
 *
 * - Outside a view, `allow` and `deny` channels both run unchanged.
 * - In a view, a `deny` `invoke` answers `{ ok: false, error: 'view-read-only' }`
 *   and its handler does not run; a `deny` one-way message is dropped and
 *   logged.
 * - A channel the table does not name is refused at registration: the app
 *   throws at startup. That is fail-closed on purpose. The classification test
 *   (test/ipc-view-policy.test.ts) runs every register function against this
 *   check, so a missing entry fails there, before any build ships. If one is
 *   ever reached anyway, the wrapper refuses it in every mode.
 *
 * The mode is read on each call through `mode()`, which index.ts supplies, so
 * the gate holds no module state.
 */

export type IpcMode = 'live' | 'view'

export const VIEW_READ_ONLY = Object.freeze({ ok: false as const, error: 'view-read-only' as const })

/** Answer to a channel the table does not name, in every mode. */
export const UNCLASSIFIED_CHANNEL = Object.freeze({ ok: false as const, error: 'unclassified-channel' as const })

type InvokeListener = (event: IpcMainInvokeEvent, ...args: any[]) => unknown
type MessageListener = (event: IpcMainEvent, ...args: any[]) => void

/** The registration surface every `register*Ipc` takes. */
export interface GatedIpc {
  handle(channel: string, listener: InvokeListener): void
  handleOnce(channel: string, listener: InvokeListener): void
  removeHandler(channel: string): void
  on(channel: string, listener: MessageListener): GatedIpc
  once(channel: string, listener: MessageListener): GatedIpc
  removeListener(channel: string, listener: MessageListener): GatedIpc
}

export interface GateOptions {
  mode: () => IpcMode
  /** Where a dropped message is reported. Defaults to console.warn. */
  log?: (line: string) => void
}

/** Whether a call on `channel` may run now: 'run', or the reason it may not. */
function decide(channel: string, mode: IpcMode): 'run' | 'view-read-only' | 'unclassified' {
  const policy = viewPolicyOf(channel)
  if (policy === 'allow') return 'run'
  if (policy === 'deny') return mode === 'view' ? 'view-read-only' : 'run'
  return 'unclassified'
}

function classified(channel: string): void {
  if (viewPolicyOf(channel) === undefined) {
    throw new Error(`IPC channel "${channel}" is not in IPC_VIEW_POLICY (src/main/ipc/view-policy.ts): classify it allow or deny`)
  }
}

export function createGatedIpc(real: Pick<IpcMain, 'handle' | 'handleOnce' | 'removeHandler' | 'on' | 'once' | 'removeListener'>, opts: GateOptions): GatedIpc {
  const log = opts.log ?? ((line: string) => console.warn(line))
  // The wrappers registered for each listener, in registration order, so
  // removeListener finds one even when the same listener was added twice (it
  // removes the latest, as an EventEmitter does). A `once` wrapper leaves the
  // list when it fires.
  const wrapped = new Map<string, Map<MessageListener, MessageListener[]>>()
  const track = (channel: string, listener: MessageListener, wrapper: MessageListener): void => {
    let forChannel = wrapped.get(channel)
    if (!forChannel) wrapped.set(channel, forChannel = new Map())
    const list = forChannel.get(listener)
    if (list) list.push(wrapper)
    else forChannel.set(listener, [wrapper])
  }
  const untrack = (channel: string, listener: MessageListener, wrapper?: MessageListener): MessageListener | undefined => {
    const forChannel = wrapped.get(channel)
    const list = forChannel?.get(listener)
    if (!forChannel || !list) return undefined
    const i = wrapper ? list.lastIndexOf(wrapper) : list.length - 1
    if (i < 0) return undefined
    const [gone] = list.splice(i, 1)
    if (!list.length) forChannel.delete(listener)
    if (!forChannel.size) wrapped.delete(channel)
    return gone
  }

  const invoke = (channel: string, listener: InvokeListener): InvokeListener => (event, ...args) => {
    const verdict = decide(channel, opts.mode())
    if (verdict === 'run') return listener(event, ...args)
    return verdict === 'view-read-only' ? VIEW_READ_ONLY : UNCLASSIFIED_CHANNEL
  }

  const message = (channel: string, listener: MessageListener, once: boolean): MessageListener => {
    const wrapper: MessageListener = (event, ...args) => {
      if (once) untrack(channel, listener, wrapper)
      const verdict = decide(channel, opts.mode())
      if (verdict === 'run') { listener(event, ...args); return }
      log(`[ipc] dropped ${channel}: ${verdict}`)
    }
    track(channel, listener, wrapper)
    return wrapper
  }

  const gated: GatedIpc = {
    handle(channel, listener) { classified(channel); real.handle(channel, invoke(channel, listener)) },
    handleOnce(channel, listener) { classified(channel); real.handleOnce(channel, invoke(channel, listener)) },
    removeHandler(channel) { real.removeHandler(channel) },
    on(channel, listener) { classified(channel); real.on(channel, message(channel, listener, false)); return gated },
    once(channel, listener) { classified(channel); real.once(channel, message(channel, listener, true)); return gated },
    removeListener(channel, listener) {
      const wrapper = untrack(channel, listener)
      if (wrapper) real.removeListener(channel, wrapper)
      return gated
    }
  }
  return gated
}

/** The app's one gate, over Electron's own `ipcMain`. */
export function gateMainIpc(opts: GateOptions): GatedIpc {
  return createGatedIpc(ipcMain, opts)
}
