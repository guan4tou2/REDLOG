import { ipcMain, webContents, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { marked } from '../../core/perf-marks'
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
 *
 * The ratchet reads source text, so a computed access it cannot see (an
 * `electron[name]` it refuses today, or one a dependency makes) is caught at
 * run time instead: `audit()` checks that every listener on the real ipcMain
 * and every invoke handler is a wrapper this gate made, in the number it made,
 * and that no webContents or frame has an `ipc-message` listener or a
 * per-frame `.ipc` registration. index.ts runs it after registration, on every
 * new webContents and each frame load, and `canEnterView()` runs it again.
 * Any finding marks the gate breached: from then on every call in view mode is
 * refused (`GATE_BREACHED`) and `canEnterView()` says no. index.ts also stops
 * the app in dev and CI (fail closed); a packaged build logs and keeps running
 * live.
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

/** Answer to every call in view mode once an audit has found a channel that
 *  does not go through the gate. */
export const GATE_BREACHED = Object.freeze({ ok: false as const, error: 'ipc-gate-breached' as const })

export interface GateOptions {
  mode: () => IpcMode
  /** Where a dropped message is reported. Defaults to console.warn. */
  log?: (line: string) => void
  /** Called once per audit that finds something, with what it found. */
  onBreach?: (problems: string[]) => void
  /** Whether overrideForTest works: index.ts passes the e2e test hook. */
  testOverrides?: boolean
}

/** What the audit reads off a webContents: Electron's own shape, narrowed. */
export interface AuditableContents {
  id: number
  isDestroyed(): boolean
  listenerCount(event: string): number
  ipc?: unknown
  mainFrame?: { framesInSubtree?: ReadonlyArray<{ ipc?: unknown; url?: string }> } | null
  on?(event: string, listener: (...args: unknown[]) => void): unknown
}

type RealIpcMain = Pick<IpcMain, 'handle' | 'handleOnce' | 'removeHandler' | 'on' | 'once' | 'removeListener'>
  & Partial<Pick<IpcMain, 'eventNames' | 'listeners'>>

/** The gate index.ts holds: the registration surface, plus its audit. */
export interface GateControl extends GatedIpc {
  /** Audit the real ipcMain and every given webContents; [] when all is gated. */
  audit(contents?: Iterable<AuditableContents>): string[]
  /** Audit one webContents now, and again on each of its page and frame loads. */
  watchContents(contents: AuditableContents): void
  /** Whether a view may open: a full audit finds nothing and none ever did. */
  canEnterView(contents?: Iterable<AuditableContents>): { ok: true } | { ok: false; problems: string[] }
  /** e2e only (REDLOG_E2E): replace a channel's invoke handler with a
   *  fixture, through the gate, so the audit sees the gate's own wrapper and
   *  the channel keeps its policy. Throws outside an e2e launch. */
  overrideForTest(channel: string, listener: InvokeListener): void
}

/** Whether a call on `channel` may run now: 'run', or the reason it may not. */
function decide(channel: string, mode: IpcMode, breached: boolean): 'run' | 'view-read-only' | 'unclassified' | 'breached' {
  const policy = viewPolicyOf(channel)
  if (policy === undefined) return 'unclassified'
  if (mode === 'view' && breached) return 'breached'
  if (policy === 'allow') return 'run'
  return mode === 'view' ? 'view-read-only' : 'run'
}

function refusal(verdict: 'view-read-only' | 'unclassified' | 'breached') {
  return verdict === 'view-read-only' ? VIEW_READ_ONLY : verdict === 'breached' ? GATE_BREACHED : UNCLASSIFIED_CHANNEL
}

function classified(channel: string): void {
  if (viewPolicyOf(channel) === undefined) {
    throw new Error(`IPC channel "${channel}" is not in IPC_VIEW_POLICY (src/main/ipc/view-policy.ts): classify it allow or deny`)
  }
}

/**
 * What Electron itself registers, which the audit accepts (Electron 45, read
 * off a running app):
 * - every IpcMain-shaped object (ipcMain, webContents.ipc, frame.ipc) gets one
 *   no-op `error` listener in its constructor, so an emitted error does not
 *   throw;
 * - ipcMain gets the shared-texture release handler, Electron's own channel
 *   (no `area:name` shape, never one of the app's).
 * Anything else, or a second `error` listener, is a finding.
 */
const ELECTRON_OWN_LISTENERS: Readonly<Record<string, number>> = Object.freeze({ error: 1 })
const ELECTRON_OWN_HANDLERS: readonly string[] = Object.freeze(['IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN'])

function electronOwnListeners(name: string): number {
  return Object.prototype.hasOwnProperty.call(ELECTRON_OWN_LISTENERS, name) ? ELECTRON_OWN_LISTENERS[name] : 0
}

/** Electron keeps invoke handlers in a private map on every IpcMain-shaped
 *  object (ipcMain, webContents.ipc, frame.ipc). Read it when it is there. */
function invokeHandlers(target: unknown): Map<string, unknown> | null {
  const handlers = (target as { _invokeHandlers?: unknown } | null | undefined)?._invokeHandlers
  return handlers instanceof Map ? handlers : null
}

/** The registrations on a per-frame or per-contents `ipc`: listener names and
 *  invoke handlers. Both must be empty: the app registers nothing there. */
function perFrameRegistrations(target: unknown): string[] {
  if (!target || typeof target !== 'object') return []
  const emitter = target as { eventNames?: () => Array<string | symbol>; listenerCount?: (n: string | symbol) => number }
  const names = typeof emitter.eventNames === 'function'
    ? emitter.eventNames().filter((n) => (emitter.listenerCount?.(n) ?? 1) > electronOwnListeners(String(n))).map(String)
    : []
  return [...names, ...[...(invokeHandlers(target)?.keys() ?? [])].map((c) => `handle ${c}`)]
}

export function createGatedIpc(real: RealIpcMain, opts: GateOptions): GateControl {
  const log = opts.log ?? ((line: string) => console.warn(line))
  let breached = false
  // Every wrapper this gate made: the audit accepts only these.
  const ours = new WeakSet<object>()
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
  const wrappedCount = (channel: string): number =>
    [...(wrapped.get(channel)?.values() ?? [])].reduce((n, list) => n + list.length, 0)

  const invoke = (channel: string, listener: InvokeListener): InvokeListener => {
    const wrapper: InvokeListener = (event, ...args) => {
      const verdict = decide(channel, opts.mode(), breached)
      return verdict === 'run' ? marked(`ipc ${channel}`, () => listener(event, ...args)) : refusal(verdict)
    }
    ours.add(wrapper)
    return wrapper
  }

  const message = (channel: string, listener: MessageListener, once: boolean): MessageListener => {
    const wrapper: MessageListener = (event, ...args) => {
      if (once) untrack(channel, listener, wrapper)
      const verdict = decide(channel, opts.mode(), breached)
      if (verdict === 'run') { listener(event, ...args); return }
      log(`[ipc] dropped ${channel}: ${verdict}`)
    }
    ours.add(wrapper)
    track(channel, listener, wrapper)
    return wrapper
  }

  const auditMain = (): string[] => {
    const problems: string[] = []
    for (const name of real.eventNames?.() ?? []) {
      const channel = String(name)
      const listeners = real.listeners?.(name as string) ?? []
      const foreign = listeners.filter((l) => !ours.has(l as object)).length - electronOwnListeners(channel)
      if (foreign > 0) problems.push(`ipcMain: ${foreign} listener(s) on "${channel}" not registered through the gate`)
      const expected = wrappedCount(channel) + Math.min(electronOwnListeners(channel), listeners.length)
      if (listeners.length !== expected) problems.push(`ipcMain: "${channel}" has ${listeners.length} listener(s), the gate registered ${wrappedCount(channel)}`)
    }
    for (const [channel, handler] of invokeHandlers(real) ?? []) {
      if (ELECTRON_OWN_HANDLERS.includes(channel) && viewPolicyOf(channel) === undefined) continue
      if (!ours.has(handler as object)) problems.push(`ipcMain: the handler for "${channel}" was not registered through the gate`)
    }
    return problems
  }

  const auditContents = (wc: AuditableContents): string[] => {
    if (wc.isDestroyed()) return []
    const problems: string[] = []
    for (const event of ['ipc-message', 'ipc-message-sync']) {
      const n = wc.listenerCount(event)
      if (n) problems.push(`webContents ${wc.id}: ${n} '${event}' listener(s)`)
    }
    for (const r of perFrameRegistrations(wc.ipc)) problems.push(`webContents ${wc.id}: per-contents ipc registration (${r})`)
    let frames: ReadonlyArray<{ ipc?: unknown; url?: string }> = []
    try { frames = wc.mainFrame?.framesInSubtree ?? [] } catch { /* a frame that is going away */ }
    for (const frame of frames) {
      let target: unknown
      try { target = frame.ipc } catch { continue }
      for (const r of perFrameRegistrations(target)) problems.push(`webContents ${wc.id}: per-frame ipc registration (${r})`)
    }
    return problems
  }

  const report = (problems: string[]): string[] => {
    if (problems.length) {
      breached = true
      log(`[ipc] gate audit failed: ${problems.join('; ')}`)
      opts.onBreach?.(problems)
    }
    return problems
  }

  const gated: GateControl = {
    handle(channel, listener) { classified(channel); real.handle(channel, invoke(channel, listener)) },
    handleOnce(channel, listener) { classified(channel); real.handleOnce(channel, invoke(channel, listener)) },
    removeHandler(channel) { real.removeHandler(channel) },
    overrideForTest(channel, listener) {
      if (!opts.testOverrides) throw new Error('overrideForTest is for an e2e launch only (testOverrides off)')
      classified(channel)
      real.removeHandler(channel)
      real.handle(channel, invoke(channel, listener))
    },
    on(channel, listener) { classified(channel); real.on(channel, message(channel, listener, false)); return gated },
    once(channel, listener) { classified(channel); real.once(channel, message(channel, listener, true)); return gated },
    removeListener(channel, listener) {
      const wrapper = untrack(channel, listener)
      if (wrapper) real.removeListener(channel, wrapper)
      return gated
    },
    audit(contents = []) {
      return report([...auditMain(), ...[...contents].flatMap(auditContents)])
    },
    watchContents(wc) {
      const check = (): void => { report([...auditMain(), ...auditContents(wc)]) }
      check()
      wc.on?.('did-finish-load', check)
      wc.on?.('did-frame-finish-load', check)
    },
    canEnterView(contents = []) {
      const problems = gated.audit(contents)
      if (problems.length) return { ok: false, problems }
      if (breached) return { ok: false, problems: ['an earlier audit found a channel outside the gate'] }
      return { ok: true }
    }
  }
  return gated
}

/** The app's one gate, over Electron's own `ipcMain`. */
export function gateMainIpc(opts: GateOptions): GateControl {
  return createGatedIpc(ipcMain, opts)
}

/** Every webContents Electron has: what a full audit reads. */
export function allContents(): AuditableContents[] {
  return webContents.getAllWebContents() as unknown as AuditableContents[]
}
