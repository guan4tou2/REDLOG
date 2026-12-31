import { ipcMain, webContents, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { marked } from '../../core/perf-marks'
import { listenersByEvent } from './first-sight'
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
 * `electron[name]` it refuses, a `require`, `eval` or `createRequire` it cannot
 * follow, or one a dependency makes) is caught at run time instead. `audit()`
 * checks:
 * - every listener on the real ipcMain and every invoke handler is a wrapper
 *   this gate made, in the number it made, or one Electron had registered when
 *   the gate was created (by function identity);
 * - no webContents has any listener on an event that sees renderer traffic
 *   (`-ipc-*`, `ipc-message*`, `console-message`), and on every other event
 *   only the listeners it had when Electron created it, the ones the window
 *   and the app add as it is created (`CREATION_EVENTS`, capped), and the
 *   lifecycle ones the app adds later (`LATER_EVENTS`, capped), all by
 *   function identity;
 * - every listener and handler the gate registered is still on ipcMain;
 * - no per-contents or per-frame `.ipc` holds anything but Electron's one
 *   `error` listener;
 * - none of the schemes it is given (and http, https, file) is handled or
 *   intercepted, on the default session or on a session any webContents
 *   uses, except the allowlisted ones. Electron lists neither every
 *   registered scheme nor `session.webRequest` listeners, so a scheme the
 *   audit is not told about, and a replaced webRequest listener, are not
 *   seen here.
 * index.ts runs it after registration, on every new webContents and each
 * frame load, and while a view is open on a timer and on window focus;
 * `canEnterView()` runs it again over the contents it is given.
 * Any finding marks the gate breached: from then on every call in view mode is
 * refused (`GATE_BREACHED`) and `canEnterView()` says no. index.ts also stops
 * the app in dev and CI (fail closed); a packaged build logs and keeps running
 * live. In a view, a message that carries message ports is dropped.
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
  /** The protocol module (the default session's), so the audit can ask
   *  which schemes are served. Each audited webContents' own session is asked
   *  too. */
  protocol?: ProtocolLike
  /** The custom schemes to ask about: every scheme the app registers as
   *  privileged, and any other name worth checking. */
  schemes?: readonly string[]
  /** What a webContents held when Electron created it, recorded by
   *  ipc/first-sight.ts from web-contents-created before any other code's
   *  listener. index.ts always passes it; a webContents it has no record of
   *  is a finding (fail closed). Without the option (unit tests of other
   *  rules), watchContents records first sight itself. */
  firstSight?: (contents: object) => ReadonlyMap<string, ReadonlySet<unknown>> | undefined
  /** Whether ipc/first-sight.ts's listener is still the first on
   *  web-contents-created. watchContents asks on every new contents and each
   *  load: code loaded after startup that prepends ahead of it is a finding
   *  (index.ts also checks once at ready, first-sight-guard.ts). */
  firstSightIsFirst?: () => boolean
  /** Runs a function after the current task: when watchContents records what
   *  the window and the app added as the contents was created. Defaults to
   *  setImmediate. */
  defer?: (fn: () => void) => void
  /** Whether overrideForTest works: index.ts passes the e2e test hook. */
  testOverrides?: boolean
}

/** The custom schemes main may serve. Any other one handled is a finding. */
export const PROTOCOL_ALLOWLIST: readonly string[] = Object.freeze(['redlog-screenshot'])
/** Electron's built-in schemes: isProtocolHandled answers whether one is
 *  intercepted (Electron 45 lib/browser/api/protocol.ts). None may be. */
const BUILTIN_SCHEMES: readonly string[] = Object.freeze(['http', 'https', 'file'])

interface ProtocolLike { isProtocolHandled(scheme: string): boolean }

/** What the audit reads off a webContents: Electron's own shape, narrowed. */
export interface AuditableContents {
  id: number
  isDestroyed(): boolean
  listenerCount(event: string): number
  eventNames(): Array<string | symbol>
  listeners(event: string): Function[]
  session?: { protocol?: ProtocolLike } | null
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
  /** Whether a view may open: a full audit of these contents (view PR 1
   *  passes allContents()) finds nothing, and none ever did. */
  canEnterView(contents: Iterable<AuditableContents>): { ok: true } | { ok: false; problems: string[] }
  /** While a view is open, audit again (index.ts calls this on a timer and on
   *  window focus). Outside a view it does nothing and returns []. */
  reauditIfView(contents: Iterable<AuditableContents>): string[]
  /** e2e only (REDLOG_E2E): replace a channel's invoke handler with a
   *  fixture, through the gate, so the audit sees the gate's own wrapper and
   *  the channel keeps its policy. Throws outside an e2e launch, and on a
   *  channel the app never registered with handle or handleOnce. */
  overrideForTest(channel: string, listener: InvokeListener): void
}

/** The one channel that still runs after a breach in a view. */
export const QUIT_AFTER_BREACH = 'app:quit'

/** Whether a call on `channel` may run now: 'run', or the reason it may not. */
function decide(channel: string, mode: IpcMode, breached: boolean): 'run' | 'view-read-only' | 'unclassified' | 'breached' {
  const policy = viewPolicyOf(channel)
  if (policy === undefined) return 'unclassified'
  // After a breach in a view, quitting is the one way out the page still
  // has: app:quit only calls app.quit(), whose will-quit writes nothing into
  // a view. bundleView:close stays refused, because closing the view would
  // switch the breached gate back to live, where every channel runs.
  if (mode === 'view' && breached) return channel === QUIT_AFTER_BREACH ? 'run' : 'breached'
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
 * What Electron itself registers, and how the audit tells it apart.
 *
 * - On ipcMain (one no-op `error` listener from its constructor, and the
 *   shared-texture release handler; Electron 45, read off a running app): by
 *   function identity, recorded when the gate is created, and only under
 *   those names. The same name registered later is a finding, and so is
 *   anything under another name that was there at creation.
 * - On a webContents: the listeners it holds when web-contents-created
 *   fires (Electron's `_init`: `-will-add-new-contents`, `-add-new-contents`,
 *   `-run-dialog`, `-cancel-dialogs`, `newListener`, `removeListener`),
 *   recorded by identity at first sight. Nothing on `RENDERER_EVENTS` is
 *   accepted, at first sight or later.
 * - On a per-contents or per-frame `ipc` (created by Electron after the gate,
 *   so not seen at its creation): the first time the audit sees one it may
 *   hold exactly one `error` listener and nothing else; that listener's
 *   identity is recorded then, and from then on only it is accepted.
 */
const ELECTRON_OWN_LISTENER_EVENTS: readonly string[] = Object.freeze(['error'])
const ELECTRON_OWN_HANDLERS: readonly string[] = Object.freeze(['IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN'])

/**
 * The webContents events that carry renderer traffic into main. They must
 * hold no listener at all, ever: Electron 45 dispatches IPC natively
 * (lib/browser/ipc-dispatch.ts) and puts none of its own here, and the app
 * registers none. A listener that a hook attached before the gate's first
 * sight is a finding like any other.
 */
const RENDERER_EVENTS: readonly string[] = Object.freeze([
  '-ipc-message', '-ipc-message-sync', '-ipc-invoke', '-ipc-ports',
  'ipc-message', 'ipc-message-sync', 'console-message'
])

/**
 * Listeners the window and the app add in the task that creates a
 * webContents, beyond what it held at first sight. The value is the most
 * that may appear on each event in that task; any other event gaining one
 * then is a finding.
 *   unresponsive, responsive, destroyed  BrowserWindow's own (Electron 45
 *                      lib/browser/api/browser-window.ts)
 *   will-navigate      windows.ts (navigation lock)
 *   context-menu       context-menu.ts
 *   before-input-event index.ts (quit chord) and ipc/overlay.ts (HUD release),
 *                      both on the main window
 *   did-finish-load    window-show.ts (one once, on the main window)
 */
const CREATION_EVENTS: Readonly<Record<string, number>> = Object.freeze({
  unresponsive: 1,
  responsive: 1,
  destroyed: 1,
  'will-navigate': 1,
  'context-menu': 1,
  'before-input-event': 2,
  'did-finish-load': 1
})

/**
 * Listeners that may come and go after the contents was created, at most
 * this many at once. Only ipc/runtime.ts adds any: one `once` on each of the
 * three for every dependency install in flight, and there is at most one
 * install per PreflightCommand (src/core/runtime-preflight.ts, 7 names).
 * Every other event, including Electron 45's navigation events
 * (`did-start-navigation`, `did-redirect-navigation`, `did-fail-load`,
 * `did-navigate-in-page`, `did-stop-loading`), gets no listener after
 * creation: Electron 45's loadURL is native and adds none, and the app adds
 * none. This gate's own two load listeners are known by identity.
 */
const LATER_EVENTS: Readonly<Record<string, number>> = Object.freeze({
  'did-start-loading': 7,
  destroyed: 7,
  'render-process-gone': 7
})

function capOf(table: Readonly<Record<string, number>>, name: string): number {
  return Object.prototype.hasOwnProperty.call(table, name) ? table[name] : 0
}

/** Electron keeps invoke handlers in a private map on every IpcMain-shaped
 *  object (ipcMain, webContents.ipc, frame.ipc). Read it when it is there. */
function invokeHandlers(target: unknown): Map<string, unknown> | null {
  const handlers = (target as { _invokeHandlers?: unknown } | null | undefined)?._invokeHandlers
  return handlers instanceof Map ? handlers : null
}

/** What the audit knows of a webContents' listeners. */
interface Sight {
  /** At first sight. */
  first: ReadonlyMap<string, ReadonlySet<unknown>>
  /** Added by the window and the app in the creating task; null until it ends. */
  creation: Map<string, Set<unknown>> | null
  /** First sight had no record of it: every audit reports that. */
  unseen: boolean
}

export function createGatedIpc(real: RealIpcMain, opts: GateOptions): GateControl {
  const log = opts.log ?? ((line: string) => console.warn(line))
  let breached = false
  // Every wrapper this gate made: the audit accepts only these.
  const ours = new WeakSet<object>()
  // Electron's own on ipcMain: what was there when the gate was created, and
  // only under the names Electron uses. Anything else there already is a
  // finding like any other (an import-time registration does not get in).
  const electronOwn = new WeakSet<object>()
  for (const name of ELECTRON_OWN_LISTENER_EVENTS) for (const l of real.listeners?.(name) ?? []) electronOwn.add(l as object)
  // #315 item 8: Electron's own invoke handlers are blocked in a view. Each is
  // put behind a wrapper that refuses while the mode is 'view' and calls
  // Electron's handler otherwise; the wrapper is what the audit accepts.
  const ownHandlers = invokeHandlers(real)
  for (const [channel, handler] of [...(ownHandlers ?? [])]) {
    if (!ELECTRON_OWN_HANDLERS.includes(channel) || typeof handler !== 'function') continue
    const original = handler as InvokeListener
    const blocked: InvokeListener = (event, ...args) => opts.mode() === 'view' ? VIEW_READ_ONLY : original(event, ...args)
    ownHandlers!.set(channel, blocked)
    electronOwn.add(blocked)
  }
  // Per webContents: the listeners it held at first sight, and those the
  // window and the app added in the task that created it (null until then).
  const sight = new WeakMap<object, Sight>()
  const defer = opts.defer ?? ((fn: () => void) => { setImmediate(fn) })
  // Per contents or frame `ipc`: Electron's own listeners, from first sight.
  const ipcOwn = new WeakMap<object, Set<unknown>>()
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
  // Channels the app registered an invoke handler on, through handle or
  // handleOnce: the only ones overrideForTest may replace.
  const invokeChannels = new Set<string>()
  // The gate's live handler on each invoke channel, so the audit can see one
  // removed or replaced on ipcMain behind the gate's back.
  const liveHandlers = new Map<string, InvokeListener>()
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
      const mode = opts.mode()
      // A message port is a second channel from the renderer, which the gate
      // cannot see: in a view a message that carries one is dropped.
      const ports = (event as { ports?: unknown } | null | undefined)?.ports
      if (mode === 'view' && Array.isArray(ports) && ports.length > 0) {
        log(`[ipc] dropped ${channel}: carries message ports in view mode`)
        return
      }
      const verdict = decide(channel, mode, breached)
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
      const own = listeners.filter((l) => electronOwn.has(l as object)).length
      const foreign = listeners.filter((l) => !ours.has(l as object) && !electronOwn.has(l as object)).length
      if (foreign > 0) problems.push(`ipcMain: ${foreign} listener(s) on "${channel}" not registered through the gate`)
      if (listeners.length !== wrappedCount(channel) + own) problems.push(`ipcMain: "${channel}" has ${listeners.length} listener(s), the gate registered ${wrappedCount(channel)}`)
    }
    const handlers = invokeHandlers(real)
    for (const [channel, handler] of handlers ?? []) {
      if (electronOwn.has(handler as object)) continue
      if (!ours.has(handler as object)) problems.push(`ipcMain: the handler for "${channel}" was not registered through the gate`)
    }
    // Every registration the gate made is still there.
    if (handlers) {
      for (const [channel, handler] of liveHandlers) {
        if (handlers.get(channel) !== handler) problems.push(`ipcMain: the gate's handler for "${channel}" was removed or replaced outside the gate`)
      }
    }
    if (real.listeners) {
      for (const [channel, forChannel] of wrapped) {
        const present = real.listeners(channel)
        const missing = [...forChannel.values()].flat().filter((w) => !present.includes(w)).length
        if (missing) problems.push(`ipcMain: ${missing} of the gate's listener(s) on "${channel}" removed outside the gate`)
      }
    }
    return problems
  }

  /** A per-contents or per-frame `ipc`: at first sight one `error` listener
   *  (Electron's) and nothing else; after that, only that listener. */
  const auditIpcObject = (where: string, target: unknown): string[] => {
    if (!target || typeof target !== 'object') return []
    const emitter = target as { eventNames?: () => Array<string | symbol>; listeners?: (n: string | symbol) => unknown[] }
    const problems: string[] = []
    let own = ipcOwn.get(target)
    if (!own) {
      own = new Set(emitter.listeners?.('error')?.slice(0, 1) ?? [])
      ipcOwn.set(target, own)
    }
    for (const name of emitter.eventNames?.() ?? []) {
      const foreign = (emitter.listeners?.(name) ?? []).filter((l) => !own!.has(l))
      if (foreign.length) problems.push(`${where}: ipc registration (${String(name)})`)
    }
    for (const c of invokeHandlers(target)?.keys() ?? []) problems.push(`${where}: ipc registration (handle ${c})`)
    return problems
  }

  /** First sight: from ipc/first-sight.ts when it saw the contents created,
   *  else what it holds now. */
  const sightOf = (wc: AuditableContents): Sight => {
    let seen = sight.get(wc)
    if (!seen) {
      const recorded = opts.firstSight ? opts.firstSight(wc) : listenersByEvent(wc)
      // No record means the contents was created where first sight could not
      // see it: what it holds now is not trusted, and the audit reports it.
      seen = { first: recorded ?? listenersByEvent(wc), creation: null, unseen: !recorded }
      sight.set(wc, seen)
    }
    return seen
  }
  /** After the creating task: what the window and the app added then. */
  const recordCreation = (wc: AuditableContents): void => {
    const seen = sightOf(wc)
    if (seen.creation) return
    const creation = new Map<string, Set<unknown>>()
    for (const [event, now] of listenersByEvent(wc)) {
      if (RENDERER_EVENTS.includes(event)) continue
      const added = [...now].filter((l) => !seen.first.get(event)?.has(l) && !ours.has(l as object))
      if (added.length) creation.set(event, new Set(added))
    }
    seen.creation = creation
  }

  const auditContents = (wc: AuditableContents): string[] => {
    if (wc.isDestroyed()) return []
    const problems: string[] = []
    const seen = sightOf(wc)
    if (seen.unseen) problems.push(`webContents ${wc.id}: first sight has no record of it being created; its listeners are not trusted`)
    for (const name of wc.eventNames()) {
      const event = String(name)
      const now = wc.listeners(event).filter((l) => !ours.has(l as object))
      if (RENDERER_EVENTS.includes(event)) {
        if (now.length) problems.push(`webContents ${wc.id}: ${now.length} '${event}' listener(s); none may be registered`)
        continue
      }
      const first = seen.first.get(event)
      const creation = seen.creation?.get(event)
      // Before the creating task has ended, anything new counts as creation.
      const atCreation = seen.creation ? (creation?.size ?? 0) : now.filter((l) => !first?.has(l)).length
      if (atCreation > capOf(CREATION_EVENTS, event)) {
        problems.push(`webContents ${wc.id}: ${atCreation} '${event}' listener(s) added as it was created, at most ${capOf(CREATION_EVENTS, event)}`)
      }
      if (!seen.creation) continue
      const later = now.filter((l) => !first?.has(l) && !creation?.has(l)).length
      if (later > capOf(LATER_EVENTS, event)) {
        problems.push(`webContents ${wc.id}: ${later} '${event}' listener(s) added after it was created, at most ${capOf(LATER_EVENTS, event)}`)
      }
    }
    problems.push(...auditIpcObject(`webContents ${wc.id} per-contents`, wc.ipc))
    let frames: ReadonlyArray<{ ipc?: unknown; url?: string }> = []
    try { frames = wc.mainFrame?.framesInSubtree ?? [] } catch { /* a frame that is going away */ }
    for (const frame of frames) {
      let target: unknown
      try { target = frame.ipc } catch { continue }
      problems.push(...auditIpcObject(`webContents ${wc.id} per-frame`, target))
    }
    return problems
  }

  const auditProtocols = (contents: Iterable<AuditableContents>): string[] => {
    const protocols = new Set<ProtocolLike>()
    if (opts.protocol) protocols.add(opts.protocol)
    for (const wc of contents) {
      if (wc.isDestroyed()) continue
      const p = wc.session?.protocol
      if (p && typeof p.isProtocolHandled === 'function') protocols.add(p)
    }
    const problems: string[] = []
    const schemes = new Set([...(opts.schemes ?? []), ...PROTOCOL_ALLOWLIST, ...BUILTIN_SCHEMES])
    let i = 0
    for (const p of protocols) {
      const where = p === opts.protocol ? 'the default session' : `session ${++i}`
      for (const scheme of schemes) {
        let handled = false
        try { handled = p.isProtocolHandled(scheme) } catch { continue }
        if (handled && !PROTOCOL_ALLOWLIST.includes(scheme)) {
          problems.push(`protocol: '${scheme}' is ${BUILTIN_SCHEMES.includes(scheme) ? 'intercepted' : 'handled'} on ${where} and not allowlisted`)
        }
      }
    }
    return problems
  }

  /** first-sight.ts's listener pushed off the front of web-contents-created. */
  const displaced = (): string[] => (opts.firstSightIsFirst && !opts.firstSightIsFirst()
    ? ["app: first sight's listener is no longer the first on web-contents-created"]
    : [])

  const report = (problems: string[]): string[] => {
    if (problems.length) {
      breached = true
      log(`[ipc] gate audit failed: ${problems.join('; ')}`)
      opts.onBreach?.(problems)
    }
    return problems
  }

  const gated: GateControl = {
    handle(channel, listener) {
      classified(channel)
      invokeChannels.add(channel)
      const wrapper = invoke(channel, listener)
      real.handle(channel, wrapper)
      liveHandlers.set(channel, wrapper)
    },
    // Built from handle + removeHandler, so the handler on ipcMain is this
    // gate's own wrapper and not a closure of Electron's handleOnce.
    handleOnce(channel, listener) {
      classified(channel)
      invokeChannels.add(channel)
      let done = false
      const inner = invoke(channel, listener)
      const once: InvokeListener = (event, ...args) => {
        if (!done) {
          done = true
          real.removeHandler(channel)
          if (liveHandlers.get(channel) === once) liveHandlers.delete(channel)
        }
        return inner(event, ...args)
      }
      ours.add(once)
      real.handle(channel, once)
      liveHandlers.set(channel, once)
    },
    removeHandler(channel) { real.removeHandler(channel); liveHandlers.delete(channel) },
    overrideForTest(channel, listener) {
      if (!opts.testOverrides) throw new Error('overrideForTest is for an e2e launch only (testOverrides off)')
      classified(channel)
      if (!invokeChannels.has(channel)) throw new Error(`overrideForTest: "${channel}" is not an invoke channel (no handle or handleOnce registered it)`)
      real.removeHandler(channel)
      const wrapper = invoke(channel, listener)
      real.handle(channel, wrapper)
      liveHandlers.set(channel, wrapper)
    },
    on(channel, listener) { classified(channel); real.on(channel, message(channel, listener, false)); return gated },
    once(channel, listener) { classified(channel); real.once(channel, message(channel, listener, true)); return gated },
    removeListener(channel, listener) {
      const wrapper = untrack(channel, listener)
      if (wrapper) real.removeListener(channel, wrapper)
      return gated
    },
    audit(contents = []) {
      const list = [...contents]
      return report([...displaced(), ...auditMain(), ...auditProtocols(list), ...list.flatMap(auditContents)])
    },
    watchContents(wc) {
      // First sight now (or as ipc/first-sight.ts recorded it); what the
      // window and the app add, after this task. This gate's own two load
      // listeners are known by identity.
      sightOf(wc)
      const check = (): void => { report([...displaced(), ...auditMain(), ...auditProtocols([wc]), ...auditContents(wc)]) }
      ours.add(check)
      // Now, as the contents is created: whatever ran ahead of first sight has
      // already seen it.
      report(displaced())
      wc.on?.('did-finish-load', check)
      wc.on?.('did-frame-finish-load', check)
      defer(() => { if (!wc.isDestroyed()) { recordCreation(wc); check() } })
    },
    reauditIfView(contents) {
      return opts.mode() === 'view' ? gated.audit(contents) : []
    },
    canEnterView(contents) {
      // No default: a view must be audited over every contents there is.
      if (contents == null) throw new TypeError('canEnterView needs the contents to audit (allContents())')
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
