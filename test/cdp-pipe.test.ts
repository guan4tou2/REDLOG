import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PassThrough } from 'stream'

// #99: the capture browser is read over --remote-debugging-pipe. This stands
// in for Chrome on the other end of that pipe: it answers the connector's
// commands and sends the target and console events Chrome would.

const ingested: Array<{ type: string; data: Record<string, unknown>; opts: Record<string, unknown> }> = []
vi.mock('../src/core/ingest', () => ({
  ingestEvent: (type: string, data: Record<string, unknown>, opts: Record<string, unknown>) => {
    ingested.push({ type, data, opts })
    return null
  }
}))

const cdp = await import('../src/main/services/cdp-connector')
const { eventBus } = await import('../src/core/event-bus')

interface Sent { id: number; method: string; params: Record<string, unknown>; sessionId?: string }

function fakeChrome() {
  const input = new PassThrough()   // what RedLog writes (Chrome's fd 3)
  const output = new PassThrough()  // what Chrome writes (its fd 4)
  const sent: Sent[] = []
  let buf = ''
  let nextSession = 1
  const emit = (msg: Record<string, unknown>): void => { output.write(JSON.stringify(msg) + '\0') }
  input.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8')
    let end: number
    while ((end = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, end)) as Sent
      buf = buf.slice(end + 1)
      sent.push(msg)
      const result = msg.method === 'Target.attachToTarget' ? { sessionId: `S${nextSession++}` }
        : msg.method === 'Target.createTarget' ? { targetId: 'T-new' }
          : {}
      emit({ id: msg.id, result, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) })
    }
  })
  const page = (method: 'Target.targetCreated' | 'Target.targetInfoChanged', targetId: string, url: string, title = ''): void =>
    emit({ method, params: { targetInfo: { targetId, type: 'page', url, title } } })
  return { pipe: { input, output }, sent, emit, page }
}

const settle = (ms = 650): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const identity = (): { projectId: string; engagementId: string; operatorId: string } =>
  ({ projectId: 'p-a', engagementId: 'eng-a', operatorId: 'op' })

describe('the capture browser over its debugging pipe', () => {
  beforeEach(() => { ingested.length = 0; eventBus.resume() })
  afterEach(() => { cdp.stopCdpMonitor(); eventBus.resume() })

  it('asks Chrome to report its targets as soon as it starts', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    await settle(50)
    expect(chrome.sent[0]).toMatchObject({ method: 'Target.setDiscoverTargets', params: { discover: true } })
  })

  it('records a navigation with the title that arrives after the URL', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    chrome.page('Target.targetCreated', 'T1', 'about:blank')
    chrome.page('Target.targetInfoChanged', 'T1', 'https://target.example/login')
    chrome.page('Target.targetInfoChanged', 'T1', 'https://target.example/login', 'Sign in')
    await settle()
    const navs = ingested.filter((e) => e.type === 'http_navigation')
    expect(navs).toHaveLength(1)
    expect(navs[0].data).toMatchObject({
      subtype: 'navigation', url: 'https://target.example/login', prev_url: 'about:blank',
      title: 'Sign in', host: 'target.example', tab_id: 'T1'
    })
    expect(navs[0].opts).toMatchObject({ engagementId: 'eng-a', operatorId: 'op' })
  })

  it('reports each page of a quick click-through with its own URL and previous URL', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    chrome.page('Target.targetCreated', 'T1', 'https://a.example/', 'A')
    chrome.page('Target.targetInfoChanged', 'T1', 'https://b.example/', 'B')
    await settle()
    const navs = ingested.filter((e) => e.type === 'http_navigation').map((e) => [e.data.url, e.data.prev_url, e.data.title])
    expect(navs).toEqual([['https://a.example/', null, 'A'], ['https://b.example/', 'https://a.example/', 'B']])
  })

  it('leaves startup and browser pages out, and does not attach to them', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    chrome.page('Target.targetCreated', 'T1', 'about:blank')
    chrome.page('Target.targetCreated', 'T2', 'chrome://newtab/')
    await settle()
    expect(ingested).toHaveLength(0)
    expect(chrome.sent.some((m) => m.method === 'Target.attachToTarget')).toBe(false)
  })

  it('records a page console error from its attached session', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    chrome.page('Target.targetCreated', 'T1', 'https://target.example/app', 'App')
    await settle(100)
    const attach = chrome.sent.find((m) => m.method === 'Target.attachToTarget')
    expect(attach?.params).toEqual({ targetId: 'T1', flatten: true })
    expect(chrome.sent.filter((m) => m.sessionId === 'S1').map((m) => m.method)).toEqual(['Runtime.enable', 'Log.enable'])
    chrome.emit({ sessionId: 'S1', method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value: 'boom' }] } })
    await settle(50)
    const rows = ingested.filter((e) => e.type === 'browser')
    expect(rows).toHaveLength(1)
    expect(rows[0].data).toMatchObject({ subtype: 'console_error', message: 'boom', host: 'target.example', tab_id: 'T1' })
  })

  it('writes nothing while recording is paused', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    eventBus.pause()
    chrome.page('Target.targetCreated', 'T1', 'https://target.example/', 'T')
    await settle(100)
    chrome.emit({ sessionId: 'S1', method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ value: 'x' }] } })
    await settle()
    expect(ingested).toHaveLength(0)
  })

  it('opens a tab through the pipe, and cannot without one', async () => {
    expect(await cdp.openBrowserTab('http://redlog.verify.invalid/x')).toBe(false)
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    expect(await cdp.openBrowserTab('http://redlog.verify.invalid/x')).toBe(true)
    expect(chrome.sent.find((m) => m.method === 'Target.createTarget')?.params).toEqual({ url: 'http://redlog.verify.invalid/x' })
  })

  it('answers the mark form from the open browser without touching any port', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    chrome.page('Target.targetCreated', 'T1', 'https://target.example/admin', 'Admin')
    await settle(50)
    expect(await cdp.getActiveBrowserTab()).toMatchObject({ connected: true, url: 'https://target.example/admin', title: 'Admin' })
  })

  // Carried over from the poll-based monitor: a project that closes must not
  // leave the browser writing into the next one.
  it('reports a navigation already seen when stopped, then writes nothing more', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    chrome.page('Target.targetCreated', 'T1', 'https://target.example/one', 'One')
    await settle(50)
    cdp.stopCdpMonitor()
    expect(ingested.filter((e) => e.type === 'http_navigation').map((e) => e.data.url)).toEqual(['https://target.example/one'])
    chrome.page('Target.targetInfoChanged', 'T1', 'https://target.example/two', 'Two')
    chrome.emit({ sessionId: 'S1', method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value: 'late' }] } })
    await settle()
    expect(ingested).toHaveLength(1)
  })

  it('writes under the operator the project has now, not the one it had at launch', async () => {
    const chrome = fakeChrome()
    const open = identity()
    cdp.configureCdpMonitor({ identity: open, enabled: true, pipe: chrome.pipe })
    open.operatorId = 'op-changed'
    chrome.page('Target.targetCreated', 'T1', 'https://target.example/login', 'login')
    await settle()
    expect(ingested.map((e) => [e.opts.engagementId, e.opts.operatorId])).toEqual([['eng-a', 'op-changed']])
  })

  it('splits messages that arrive in pieces, or several to a chunk', async () => {
    const chrome = fakeChrome()
    cdp.configureCdpMonitor({ identity: identity(), enabled: true, pipe: chrome.pipe })
    const a = JSON.stringify({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'T1', type: 'page', url: 'https://x.example/é', title: 'É' } } }) + '\0'
    const b = JSON.stringify({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'T2', type: 'page', url: 'https://y.example/', title: 'Y' } } }) + '\0'
    const bytes = Buffer.from(a + b, 'utf8')
    // Cut inside the two-byte é so the decoder has to wait for the rest.
    const cut = bytes.indexOf(Buffer.from('é', 'utf8')) + 1
    chrome.pipe.output.write(bytes.subarray(0, cut))
    chrome.pipe.output.write(bytes.subarray(cut))
    await settle()
    expect(ingested.filter((e) => e.type === 'http_navigation').map((e) => [e.data.url, e.data.title]))
      .toEqual([['https://x.example/é', 'É'], ['https://y.example/', 'Y']])
  })
})
