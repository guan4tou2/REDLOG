import http from 'http'
import { ingestEvent } from '../../core/ingest'
import { eventBus } from '../../core/event-bus'
import { noteDbError } from '../../core/capture-health'
import { extractTargetWithProvenance } from '../../core/target-extractor'
import { isVerifyUrl } from '../../core/http-verify'
import type { ProjectIdentity } from '../../core/project-runtime'

// ─────────────────────────────────────────────────────────────────────────────
// CDP connector — the capture browser's navigation and console
//
// The capture browser is driven over `--remote-debugging-pipe` (#99): Chrome
// reads protocol messages on its fd 3 and writes them on fd 4, NUL-separated.
// It used to open `--remote-debugging-port=9222` instead, which is a TCP port
// with no authentication — any local program could list the tabs of a profile
// logged in to the target and trusting RedLog's CA, run script in them and
// read their cookies. And because the port was fixed, a second Chrome already
// on 9222 made RedLog's launch go on as if it worked while this connector
// recorded *that* browser's navigation and console into the engagement. A
// pipe has no address: nothing else can find it, and it can only be the
// browser RedLog started.
//
// One browser-level session carries both capture surfaces:
//
//   1. Navigation   Target.setDiscoverTargets reports every page target and
//      each change to it; a page whose URL changed is an `http_navigation`.
//
//   2. Console      each page with a real URL is attached (flat sessions) and
//      Runtime + Log are enabled on it: console.*, uncaught exceptions with
//      stack traces, and the browser's own log entries arrive as
//      `agent_type='browser'` events on the Timeline.
//
// Skips noisy URLs (chrome://, about:blank, extension pages) so startup pages
// and extension backgrounds stay out of a red-team log.
//
// `cdpPort` is now only for reading a Chrome the operator started themselves
// with a debugging port (Settings ▸ Browser, for the mark form). RedLog never
// opens that port.
// ─────────────────────────────────────────────────────────────────────────────

/** The capture browser's protocol pipe: RedLog writes to `input` (Chrome's
 *  fd 3) and reads from `output` (its fd 4). */
export interface CdpPipe {
  input: NodeJS.WritableStream
  output: NodeJS.ReadableStream
}

interface BrowserTab {
  id: string
  title: string
  url: string
  type: string
  webSocketDebuggerUrl?: string
}

interface BrowserContext {
  timedOut?: boolean
  url: string | null
  title: string | null
  connected: boolean
  // The port we are actually polling. Ships with every status read so the
  // renderer's "launch Chrome with --remote-debugging-port=N" guidance can
  // quote the real number instead of a copy of the default that goes stale
  // the moment anyone changes the port in Settings.
  port: number
}

let cdpPort = 9222
let lastContext: BrowserContext = { url: null, title: null, connected: false, port: cdpPort }

// The open's identity, held by reference and read when writing: an operator
// changed in Settings while the browser is open is the one recorded.
let identity: Readonly<ProjectIdentity> | null = null

// What a page's console events are attributed to. Kept current as the tab
// navigates, so events carry the page they came from.
interface TabSession {
  url: string
  host: string
  // Console-event dedup ring: [signature, first-seen-ms]. React dev-mode
  // slams the same warning 100+ times in a burst; we drop identical
  // (level, message, source, line) within 500ms.
  recentEvents: Map<string, number>
}

interface PageTarget {
  title: string
  /** The last URL seen, noisy or not; undefined until the first sighting. */
  lastUrl: string | undefined
  /** The flat session attached for its console, once attached. */
  sessionId: string | null
  attaching: boolean
  tab: TabSession
  /** A navigation waiting for its page title (see NAV_SETTLE_MS). */
  pendingNav: { url: string; prev: string | undefined; timer: ReturnType<typeof setTimeout> } | null
}

interface CdpMessage {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: unknown
  sessionId?: string
}

interface PipeSession {
  pipe: CdpPipe
  onData: (chunk: Buffer | string) => void
  buffer: Buffer
  nextId: number
  pending: Map<number, (msg: CdpMessage | null) => void>
  targets: Map<string, PageTarget>
  bySession: Map<string, string>
}
let session: PipeSession | null = null

// Max string sizes for browser events. Console spam can dump 200 KB per
// message; a 2 KB truncated message + 100-line stack still tells the operator
// what happened without exploding the DB.
const MAX_MSG_BYTES = 2048
const MAX_STACK_LINES = 100
const DEDUP_WINDOW_MS = 500
/** A navigation is reported with the page's title. Chrome sends the new URL
 *  first and the title in a later change, so the report waits this long for
 *  it — the old 3 s poll picked the title up by accident of its cadence. */
const NAV_SETTLE_MS = 500
const CALL_TIMEOUT_MS = 5000

// URLs that would just be noise on the timeline. blank/new-tab, in-browser
// settings, dev-tools protocol pages, and the tab-created placeholder.
function isNoisyUrl(u: string): boolean {
  if (!u) return true
  if (u === 'about:blank' || u === 'about:newtab') return true
  // A capture check (#220) is RedLog talking to itself, not a navigation the
  // operator made.
  if (isVerifyUrl(u)) return true
  return /^(chrome|edge|brave|about|devtools|view-source|chrome-extension):/i.test(u)
}

/** Send one protocol command; resolves with the reply, or null when the pipe
 *  is gone or the browser does not answer. */
function call(s: PipeSession, method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<CdpMessage | null> {
  return new Promise((resolve) => {
    const id = s.nextId++
    const timer = setTimeout(() => { s.pending.delete(id); resolve(null) }, CALL_TIMEOUT_MS)
    s.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
    try {
      s.pipe.input.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0')
    } catch {
      s.pending.delete(id); clearTimeout(timer); resolve(null)
    }
  })
}

/** Open `url` in a new tab of the running RedLog browser. */
export async function openBrowserTab(url: string): Promise<boolean> {
  const s = session
  if (!s) return false
  const reply = await call(s, 'Target.createTarget', { url })
  return typeof reply?.result?.targetId === 'string'
}

/** The port of a Chrome the operator started with a debugging port, read by
 *  the mark form when RedLog's own browser is not open. */
export function setCdpPort(port: number): void {
  cdpPort = port
}

export function configureCdpMonitor(opts: { identity?: Readonly<ProjectIdentity>; enabled?: boolean; pipe?: CdpPipe | null }): void {
  if (opts.identity !== undefined) identity = opts.identity
  if (opts.enabled) startCdpMonitor(opts.pipe ?? null)
  else if (opts.enabled === false) stopCdpMonitor()
}

/** Start reading the capture browser's pipe. Event-driven: no timer, and
 *  nothing at all without a browser to read. */
export function startCdpMonitor(pipe: CdpPipe | null = null): void {
  if (session || !pipe) return
  const s: PipeSession = {
    pipe,
    onData: (chunk) => {
      s.buffer = Buffer.concat([s.buffer, typeof chunk === 'string' ? Buffer.from(chunk) : chunk])
      let end: number
      while ((end = s.buffer.indexOf(0)) >= 0) {
        const raw = s.buffer.subarray(0, end).toString('utf8')
        s.buffer = s.buffer.subarray(end + 1)
        let msg: CdpMessage
        try { msg = JSON.parse(raw) } catch { continue }
        onMessage(s, msg)
      }
    },
    buffer: Buffer.alloc(0),
    nextId: 1,
    pending: new Map(),
    targets: new Map(),
    bySession: new Map()
  }
  session = s
  pipe.output.on('data', s.onData)
  // A browser that exits closes the pipe; a write after that must not throw
  // out of the stream. onBrowserExit stops the monitor.
  pipe.input.on('error', () => { /* the browser is gone */ })
  void call(s, 'Target.setDiscoverTargets', { discover: true })
}

export function stopCdpMonitor(): void {
  const s = session
  session = null
  if (s) {
    s.pipe.output.removeListener('data', s.onData)
    // A navigation already seen belongs to this project: report it now,
    // while the identity it happened under is still set.
    for (const [id, t] of s.targets) flushNavigation(id, t)
    for (const resolve of s.pending.values()) resolve(null)
    s.pending.clear()
  }
  // A reply already in flight resumes after this. Without an identity it
  // writes nothing; kept, it wrote the closed project's navigation into the
  // next one. Every launch configures the identity again.
  identity = null
}

function onMessage(s: PipeSession, msg: CdpMessage): void {
  if (s !== session) return
  if (typeof msg.id === 'number') {
    const resolve = s.pending.get(msg.id)
    if (resolve) { s.pending.delete(msg.id); resolve(msg) }
    return
  }
  if (!msg.method) return
  const params = msg.params ?? {}
  if (msg.sessionId) {
    const targetId = s.bySession.get(msg.sessionId)
    const target = targetId ? s.targets.get(targetId) : undefined
    if (!targetId || !target) return
    if (eventBus.paused) return
    handleCdpEvent(targetId, target.tab, msg.method, params)
    return
  }
  switch (msg.method) {
    case 'Target.targetCreated':
    case 'Target.targetInfoChanged':
      onTargetInfo(s, params.targetInfo as TargetInfo | undefined)
      return
    case 'Target.targetDestroyed': {
      const id = String(params.targetId ?? '')
      const t = s.targets.get(id)
      if (!t) return
      flushNavigation(id, t)
      if (t.sessionId) s.bySession.delete(t.sessionId)
      s.targets.delete(id)
      return
    }
    case 'Target.detachedFromTarget': {
      const sid = String(params.sessionId ?? '')
      const id = s.bySession.get(sid)
      s.bySession.delete(sid)
      const t = id ? s.targets.get(id) : undefined
      if (t) t.sessionId = null
      return
    }
  }
}

interface TargetInfo { targetId: string; type: string; url: string; title: string }

function onTargetInfo(s: PipeSession, info: TargetInfo | undefined): void {
  if (!info || info.type !== 'page' || !info.targetId) return
  let t = s.targets.get(info.targetId)
  if (!t) {
    t = { title: '', lastUrl: undefined, sessionId: null, attaching: false, tab: { url: '', host: '', recentEvents: new Map() }, pendingNav: null }
    s.targets.set(info.targetId, t)
  }
  const url = info.url || ''
  if (url !== t.lastUrl) {
    // The previous page's navigation goes out with the previous page's title.
    flushNavigation(info.targetId, t)
    const prev = t.lastUrl
    t.lastUrl = url
    t.tab.url = url
    t.tab.host = safeHost(url) || ''
    // Paused: the URL is still followed, so resuming does not report a page
    // visited while paused — but nothing is written.
    if (!isNoisyUrl(url) && !eventBus.paused) {
      const id = info.targetId
      const target = t
      target.pendingNav = { url, prev, timer: setTimeout(() => flushNavigation(id, target), NAV_SETTLE_MS) }
    }
  }
  t.title = info.title || ''
  if (!isNoisyUrl(url) && !t.sessionId && !t.attaching) void attachConsole(s, info.targetId, t)
}

async function attachConsole(s: PipeSession, targetId: string, t: PageTarget): Promise<void> {
  t.attaching = true
  const reply = await call(s, 'Target.attachToTarget', { targetId, flatten: true })
  t.attaching = false
  const sid = reply?.result?.sessionId
  if (typeof sid !== 'string' || s !== session || !s.targets.has(targetId)) return
  t.sessionId = sid
  s.bySession.set(sid, targetId)
  void call(s, 'Runtime.enable', {}, sid)
  void call(s, 'Log.enable', {}, sid)
}

/** Report a navigation that was waiting for its title, if one is. */
function flushNavigation(targetId: string, t: PageTarget): void {
  const nav = t.pendingNav
  if (!nav) return
  clearTimeout(nav.timer)
  t.pendingNav = null
  const ids = identity
  if (!ids?.operatorId || !ids.engagementId) return
  try {
    const targetHost = safeHost(nav.url)
    const detectedTarget = targetHost ? extractTargetWithProvenance(nav.url).host : undefined
    ingestEvent('http_navigation', {
      subtype: 'navigation',
      url: nav.url,
      prev_url: nav.prev ?? null,
      title: t.lastUrl === nav.url ? t.title : '',
      host: targetHost,
      tab_id: targetId,
      mitre_ttp: 'T1071.001',  // Application Layer Protocol: Web Protocols
      description: `→ ${targetHost || nav.url.slice(0, 80)}`
    }, {
      engagementId: ids.engagementId, operatorId: ids.operatorId,
      targetId: detectedTarget ?? undefined
    })
  } catch (e) {
    // additive; never break capture — but surface the error to capture-health
    // so a persistently-failing CDP capture path stops being invisible.
    noteDbError('cdp-navigation', e)
  }
}

function handleCdpEvent(
  tabId: string,
  sess: TabSession,
  method: string,
  params: Record<string, unknown>
): void {
  const ids = identity
  if (!ids?.engagementId || !ids.operatorId) return
  let data: Record<string, unknown> | null = null
  let subtype = ''

  if (method === 'Runtime.consoleAPICalled') {
    const level = String(params.type ?? 'log')  // log/info/warn/error/debug/trace
    const args = (params.args as Array<{ value?: unknown; description?: string }> | undefined) ?? []
    const message = args.map((a) => {
      if (a.value !== undefined && a.value !== null) return String(a.value)
      return String(a.description ?? '')
    }).join(' ')
    const stackFrames = params.stackTrace as { callFrames?: Array<{ url?: string; lineNumber?: number; columnNumber?: number; functionName?: string }> } | undefined
    const firstFrame = stackFrames?.callFrames?.[0]
    subtype = level === 'warning' ? 'console_warn'
      : level === 'error' ? 'console_error'
      : level === 'info' ? 'console_info'
      : level === 'debug' ? 'console_debug'
      : level === 'trace' ? 'console_trace'
      : 'console_log'
    data = {
      subtype,
      level,
      url: sess.url,
      host: sess.host,
      tab_id: tabId,
      message: truncateMessage(message),
      source: firstFrame?.url,
      line_number: firstFrame?.lineNumber,
      column_number: firstFrame?.columnNumber,
      stack_trace: stackFrames ? formatStack(stackFrames.callFrames) : undefined
    }
  } else if (method === 'Runtime.exceptionThrown') {
    const details = params.exceptionDetails as {
      text?: string
      exception?: { className?: string; description?: string }
      stackTrace?: { callFrames?: Array<{ url?: string; lineNumber?: number; columnNumber?: number; functionName?: string }> }
      lineNumber?: number
      columnNumber?: number
      url?: string
    } | undefined
    if (!details) return
    subtype = 'exception'
    const message = details.exception?.description ?? details.text ?? ''
    data = {
      subtype,
      level: 'error',
      url: sess.url,
      host: sess.host,
      tab_id: tabId,
      message: truncateMessage(message),
      exception_class: details.exception?.className,
      source: details.url,
      line_number: details.lineNumber,
      column_number: details.columnNumber,
      stack_trace: details.stackTrace ? formatStack(details.stackTrace.callFrames) : undefined
    }
  } else if (method === 'Log.entryAdded') {
    const entry = params.entry as {
      source?: string
      level?: string
      text?: string
      url?: string
      lineNumber?: number
      stackTrace?: { callFrames?: Array<{ url?: string; lineNumber?: number; columnNumber?: number; functionName?: string }> }
    } | undefined
    if (!entry) return
    subtype = 'log_entry'
    data = {
      subtype,
      level: entry.level ?? 'info',
      log_source: entry.source,  // 'network', 'deprecation', 'security', …
      url: sess.url,
      host: sess.host,
      tab_id: tabId,
      message: truncateMessage(entry.text ?? ''),
      source: entry.url,
      line_number: entry.lineNumber,
      stack_trace: entry.stackTrace ? formatStack(entry.stackTrace.callFrames) : undefined
    }
  } else {
    return  // ignore other CDP events
  }

  if (!data) return

  // Dedup identical (subtype, message, source, line_number) within DEDUP_WINDOW_MS.
  // React dev warnings + effect loops otherwise flood the DB. Keep the first,
  // drop the burst.
  const sig = `${subtype}|${data.message}|${data.source ?? ''}|${data.line_number ?? ''}`
  const now = Date.now()
  const seen = sess.recentEvents.get(sig)
  if (seen && now - seen < DEDUP_WINDOW_MS) return
  sess.recentEvents.set(sig, now)
  // Sweep entries older than 5s so the map doesn't grow unboundedly.
  if (sess.recentEvents.size > 128) {
    for (const [k, ts] of sess.recentEvents) {
      if (now - ts > 5000) sess.recentEvents.delete(k)
    }
  }

  try {
    const targetHost = sess.host
    const detectedTarget = targetHost ? extractTargetWithProvenance(sess.url).host : undefined
    const ev = ingestEvent('browser', data, {
      engagementId: ids.engagementId, operatorId: ids.operatorId,
      targetId: detectedTarget ?? undefined
    })
  } catch (e) {
    noteDbError('cdp-console', e)
  }
}

function truncateMessage(m: string): string {
  if (!m) return ''
  if (m.length <= MAX_MSG_BYTES) return m
  return m.slice(0, MAX_MSG_BYTES) + `…[+${m.length - MAX_MSG_BYTES}]`
}

function formatStack(frames: Array<{ url?: string; lineNumber?: number; columnNumber?: number; functionName?: string }> | undefined): string | undefined {
  if (!frames || frames.length === 0) return undefined
  const slice = frames.slice(0, MAX_STACK_LINES)
  return slice.map((f) => {
    const fn = f.functionName || '<anonymous>'
    const loc = f.url ? `${f.url}:${f.lineNumber ?? '?'}:${f.columnNumber ?? '?'}` : '(no source)'
    return `  at ${fn} (${loc})`
  }).join('\n')
}

function safeHost(u: string): string | null {
  try { return new URL(u).host } catch { return null }
}

function fetchJson<T>(url: string, timeout = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout }, (res) => {
      let data = ''
      res.on('data', (chunk) => (data += chunk))
      res.on('end', () => {
        try {
          resolve(JSON.parse(data))
        } catch {
          reject(new Error('Invalid JSON'))
        }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy()
      reject(Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT' }))
    })
  })
}

export async function getActiveBrowserTab(): Promise<BrowserContext> {
  // RedLog's own browser, when it is open: its current page, over the pipe.
  const s = session
  if (s) {
    const page = [...s.targets.values()].find((t) => !isNoisyUrl(t.lastUrl ?? '')) ?? [...s.targets.values()][0]
    lastContext = { url: page?.lastUrl ?? null, title: page?.title ?? null, connected: true, port: cdpPort }
    return lastContext
  }
  // Otherwise a Chrome the operator started with a debugging port, if any.
  if (cdpPort <= 0) {
    lastContext = { url: null, title: null, connected: false, port: cdpPort }
    return lastContext
  }
  try {
    const tabs = await fetchJson<BrowserTab[]>(`http://127.0.0.1:${cdpPort}/json`)
    const page = tabs.find((t) => t.type === 'page')
    if (page) {
      lastContext = { url: page.url, title: page.title, connected: true, port: cdpPort }
    } else {
      lastContext = { url: null, title: null, connected: true, port: cdpPort }
    }
  } catch (error) {
    const timedOut = (error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT'
    lastContext = { url: null, title: null, connected: false, port: cdpPort, ...(timedOut && { timedOut }) }
  }
  return lastContext
}
