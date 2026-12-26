import { ipcMain, webContents, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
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
 * - no webContents has gained a listener, since it was first watched, on an
 *   event that sees renderer traffic (`-ipc-*`, `ipc-message*`,
 *   `console-message`; by identity), nor more listeners on any other event
 *   than it had then, beyond the app's own (`APP_CONTENTS_EVENTS`);
 * - no per-contents or per-frame `.ipc` holds anything but Electron's one
 *   `error` listener;
 * - no custom scheme but the allowlisted ones is handled.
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
  /** The protocol module, so the audit can ask which schemes are served. */
  protocol?: { isProtocolHandled(scheme: string): boolean }
  /** The custom schemes to ask about: every scheme the app registers as
   *  privileged, and any other name worth checking. */
  schemes?: readonly string[]
  /** Runs a function after the current task: when watchContents takes the
   *  listener-count baseline. Defaults to setImmediate. */
  defer?: (fn: () => void) => void
  /** Whether overrideForTest works: index.ts passes the e2e test hook. */
  testOverrides?: boolean
}

/** The custom schemes main may serve. Any other one handled is a finding. */
export const PROTOCOL_ALLOWLIST: readonly string[] = Object.freeze(['redlog-screenshot'])

/** What the audit reads off a webContents: Electron's own shape, narrowed. */
export interface AuditableContents {
  id: number
  isDestroyed(): boolean
  listenerCount(event: string): number
  eventNames?(): Array<string | symbol>
  listeners?(event: string): Function[]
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
 * What Electron itself registers, and how the audit tells it apart.
 *
 * - On ipcMain (one no-op `error` listener from its constructor, and the
 *   shared-texture release handler; Electron 45, read off a running app): by
 *   function identity, recorded when the gate is created, and only under
 *   those names. The same name registered later is a finding, and so is
 *   anything under another name that was there at creation.
 * - On a webContents: the listeners on the events that see renderer traffic
 *   (`RENDERER_EVENTS`), by identity, recorded the first time watchContents
 *   sees it (index.ts calls it from web-contents-created, as Electron creates
 *   it). Every other event's listener count is recorded then too, and an
 *   increase is a finding, except on `APP_CONTENTS_EVENTS`.
 * - On a per-contents or per-frame `ipc` (created by Electron after the gate,
 *   so not seen at its creation): the first time the audit sees one it may
 *   hold exactly one `error` listener and nothing else; that listener's
 *   identity is recorded then, and from then on only it is accepted.
 */
const ELECTRON_OWN_LISTENER_EVENTS: readonly string[] = Object.freeze(['error'])
const ELECTRON_OWN_HANDLERS: readonly string[] = Object.freeze(['IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN'])

const RENDERER_EVENTS: readonly string[] = Object.freeze([
  '-ipc-message', '-ipc-message-sync', '-ipc-invoke', '-ipc-ports',
  'ipc-message', 'ipc-message-sync', 'console-message'
])

/**
 * webContents events the app itself listens on after a contents is created,
 * so a count above the first one is expected. Each carries nothing from the
 * page but a lifecycle signal, or is one of the app's own known listeners:
 *   did-finish-load, did-frame-finish-load  this gate (watchContents), window-show.ts
 *   did-start-loading, destroyed, render-process-gone  ipc/runtime.ts (an install's owner)
 *   will-navigate      windows.ts (navigation lock)
 *   context-menu       context-menu.ts
 *   before-input-event index.ts (quit chord), ipc/overlay.ts (HUD release)
 *   did-fail-load, did-stop-loading, did-start-navigation,
 *   did-redirect-navigation  Electron's own loadURL, which adds them for each
 *                      load and removes them when it settles
 * The value is the most listeners the event may hold; Infinity for the
 * lifecycle ones, which an install adds per request and removes.
 */
const APP_CONTENTS_EVENTS: Readonly<Record<string, number>> = Object.freeze({
  'did-finish-load': Infinity,
  'did-frame-finish-load': Infinity,
  'did-start-loading': Infinity,
  destroyed: Infinity,
  'render-process-gone': Infinity,
  'did-fail-load': Infinity,
  'did-stop-loading': Infinity,
  'did-start-navigation': Infinity,
  'did-redirect-navigation': Infinity,
  'will-navigate': 1,
  'context-menu': 1,
  'before-input-event': 1
})

function appContentsLimit(name: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(APP_CONTENTS_EVENTS, name) ? APP_CONTENTS_EVENTS[name] : undefined
}

/** Electron keeps invoke handlers in a private map on every IpcMain-shaped
 *  object (ipcMain, webContents.ipc, frame.ipc). Read it when it is there. */
function invokeHandlers(target: unknown): Map<string, unknown> | null {
  const handlers = (target as { _invokeHandlers?: unknown } | null | undefined)?._invokeHandlers
  return handlers instanceof Map ? handlers : null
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
  for (const [channel, handler] of invokeHandlers(real) ?? []) {
    if (ELECTRON_OWN_HANDLERS.includes(channel)) electronOwn.add(handler as object)
  }
  // Per webContents: the renderer-event listeners and the event counts seen
  // the first time it was watched.
  const firstSeen = new WeakMap<object, { renderer: Map<string, Set<unknown>>; counts: Map<string, number> | null }>()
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
  const wrappedCount = (channel: string): number =>
    [...(wrapped.get(channel)?.values() ?? [])].reduce((n, list) => n + list.length, 0)

  const invoke = (channel: string, listener: InvokeListener): InvokeListener => {
    const wrapper: InvokeListener = (event, ...args) => {
      const verdict = decide(channel, opts.mode(), breached)
      return verdict === 'run' ? listener(event, ...args) : refusal(verdict)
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
    for (const [channel, handler] of invokeHandlers(real) ?? []) {
      if (electronOwn.has(handler as object)) continue
      if (!ours.has(handler as object)) problems.push(`ipcMain: the handler for "${channel}" was not registered through the gate`)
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

  const countsOf = (wc: AuditableContents): Map<string, number> => {
    const counts = new Map<string, number>()
    for (const name of wc.eventNames?.() ?? []) counts.set(String(name), wc.listenerCount(String(name)))
    return counts
  }
  /** The renderer-event listeners are recorded at once (Electron adds its own
   *  before web-contents-created). The counts wait for `takeCounts`: a
   *  BrowserWindow and the app add their own listeners in the same task. */
  const baseline = (wc: AuditableContents, takeCounts: boolean): { renderer: Map<string, Set<unknown>>; counts: Map<string, number> | null } => {
    let seen = firstSeen.get(wc)
    if (!seen) {
      const renderer = new Map<string, Set<unknown>>()
      for (const event of RENDERER_EVENTS) renderer.set(event, new Set(wc.listeners?.(event) ?? []))
      seen = { renderer, counts: null }
      firstSeen.set(wc, seen)
    }
    if (takeCounts && !seen.counts) seen.counts = countsOf(wc)
    return seen
  }

  const auditContents = (wc: AuditableContents): string[] => {
    if (wc.isDestroyed()) return []
    const problems: string[] = []
    const seen = baseline(wc, true)
    // The events that see renderer traffic: only the listeners there at first sight.
    for (const event of RENDERER_EVENTS) {
      const listeners = wc.listeners ? wc.listeners(event) : []
      const added = wc.listeners
        ? listeners.filter((l) => !seen.renderer.get(event)!.has(l)).length
        : Math.max(0, wc.listenerCount(event) - seen.renderer.get(event)!.size)
      if (added) problems.push(`webContents ${wc.id}: ${added} '${event}' listener(s) added after it was created`)
    }
    // Every other event: no more listeners than at first sight, beyond the app's own.
    for (const name of wc.eventNames?.() ?? []) {
      const event = String(name)
      if (RENDERER_EVENTS.includes(event)) continue
      const n = wc.listenerCount(event)
      const before = seen.counts!.get(event) ?? 0
      const limit = appContentsLimit(event)
      if (n > before && (limit === undefined || n > limit)) problems.push(`webContents ${wc.id}: '${event}' has ${n} listener(s), ${before} when first seen`)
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

  const auditProtocols = (): string[] => {
    const p = opts.protocol
    if (!p) return []
    const problems: string[] = []
    for (const scheme of new Set([...(opts.schemes ?? []), ...PROTOCOL_ALLOWLIST])) {
      let handled = false
      try { handled = p.isProtocolHandled(scheme) } catch { continue }
      if (handled && !PROTOCOL_ALLOWLIST.includes(scheme)) problems.push(`protocol: '${scheme}' is handled and not allowlisted`)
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
    handle(channel, listener) { classified(channel); invokeChannels.add(channel); real.handle(channel, invoke(channel, listener)) },
    // Built from handle + removeHandler, so the handler on ipcMain is this
    // gate's own wrapper and not a closure of Electron's handleOnce.
    handleOnce(channel, listener) {
      classified(channel)
      invokeChannels.add(channel)
      let done = false
      const inner = invoke(channel, listener)
      const once: InvokeListener = (event, ...args) => {
        if (!done) { done = true; real.removeHandler(channel) }
        return inner(event, ...args)
      }
      ours.add(once)
      real.handle(channel, once)
    },
    removeHandler(channel) { real.removeHandler(channel) },
    overrideForTest(channel, listener) {
      if (!opts.testOverrides) throw new Error('overrideForTest is for an e2e launch only (testOverrides off)')
      classified(channel)
      if (!invokeChannels.has(channel)) throw new Error(`overrideForTest: "${channel}" is not an invoke channel (no handle or handleOnce registered it)`)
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
      return report([...auditMain(), ...auditProtocols(), ...[...contents].flatMap(auditContents)])
    },
    watchContents(wc) {
      // The renderer-event listeners now, as Electron created the contents;
      // the counts after this task, once the window and the app have added
      // theirs. This gate's own two load listeners are in APP_CONTENTS_EVENTS.
      baseline(wc, false)
      const check = (): void => { report([...auditMain(), ...auditProtocols(), ...auditContents(wc)]) }
      wc.on?.('did-finish-load', check)
      wc.on?.('did-frame-finish-load', check)
      defer(() => { if (!wc.isDestroyed()) { baseline(wc, true); check() } })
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
