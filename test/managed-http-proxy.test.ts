import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import {
  ManagedHttpProxy,
  buildManagedProxyArgs,
  readCaFingerprint
} from '../src/main/services/managed-http-proxy'
import {
  isManagedProxy, followCaptureEndpoint,
  managedProxyUrl, isLoopbackHost, proxyAlreadyOn
} from '../src/core/managed-proxy-url'

class FakeStream extends EventEmitter {}

class FakeChild extends EventEmitter {
  pid = 4242
  exitCode: number | null = null
  killed = false
  stdout = new FakeStream()
  stderr = new FakeStream()
  kill(): boolean {
    this.killed = true
    this.exitCode = 0
    this.emit('exit', 0, null)
    return true
  }
}

function createProxy(deps: ConstructorParameters<typeof ManagedHttpProxy>[0]): ManagedHttpProxy {
  return new ManagedHttpProxy({ probe: async () => true, ...deps })
}

describe('managed HTTP proxy', () => {
  it('retains HTTPS proof only for the live proxy generation and CA', async () => {
    const child = new FakeChild()
    let sha256 = 'CA1'
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists: () => true,
      fingerprint: () => ({ sha1: 'CA', sha256 }), readinessTimeoutMs: 100 })
    const started = proxy.start({ addonPath: '/addon.py', port: 6661, caPath: '/ca.pem' })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    const report = { scheme: 'https' as const, nonce: 'rv-test-proof', userAgent: 'curl/8', receivedAt: Date.now() }
    proxy.noteVerification({ ...report, scheme: 'http' })
    expect(proxy.status().httpsVerification).toBeUndefined()
    proxy.noteVerification({ ...report, receivedAt: 0 })
    proxy.noteVerification({ ...report, nonce: 'bad' })
    proxy.noteVerification({ ...report, rejected: true })
    expect(proxy.status().httpsVerification).toBeUndefined()
    proxy.noteVerification(report)
    expect(proxy.status().httpsVerification).toEqual(report)
    sha256 = 'CA2'
    expect(proxy.status().httpsVerification).toBeUndefined()
    sha256 = 'CA1'
    expect(proxy.status().httpsVerification).toBeUndefined()
    proxy.noteVerification(report)
    proxy.stop()
    proxy.noteVerification(report)
    expect(proxy.status().httpsVerification).toBeUndefined()
  })
  it('builds a loopback-only regular proxy using the shipped addon', () => {
    expect(buildManagedProxyArgs('/app/hooks/mitmproxy-addon.py', 8080)).toEqual([
      '--listen-host', '127.0.0.1', '--listen-port', '8080',
      '--set', 'block_global=false', '-s', '/app/hooks/mitmproxy-addon.py'
    ])
  })

  it('only claims ownership of matching loopback proxy URLs', () => {
    expect(isManagedProxy('http://127.0.0.1:8080', { host: '127.0.0.1', port: 8080 })).toBe(true)
    expect(isManagedProxy('http://localhost:8080', { host: '127.0.0.1', port: 8080 })).toBe(true)
    expect(isManagedProxy('http://127.0.0.1:9090', { host: '127.0.0.1', port: 8080 })).toBe(false)
    expect(isManagedProxy('http://10.0.0.2:8080', { host: '127.0.0.1', port: 8080 })).toBe(false)
    expect(isManagedProxy('socks5://127.0.0.1:8080', { host: '127.0.0.1', port: 8080 })).toBe(false)
  })

  // Spec 019 FR-007. browser:launch swaps the browser's proxy for the managed one
  // only under this rule; Burp on 127.0.0.1:8081 is the operator's. It used a
  // separate any-loopback-port rule, which claimed Burp too.
  it('leaves a loopback proxy on another port to the operator', () => {
    expect(isManagedProxy('http://127.0.0.1:8081', { host: '127.0.0.1', port: 8080 })).toBe(false)
  })

  // FR-008: moving the capture port moves a browser proxy that pointed at it.
  it('moves only a browser proxy that pointed at the old capture port', () => {
    expect(followCaptureEndpoint('http://127.0.0.1:8080', { host: '127.0.0.1', port: 8080 }, { host: '127.0.0.1', port: 9090 })).toBe('http://127.0.0.1:9090')
    expect(followCaptureEndpoint('http://localhost:8080', { host: '127.0.0.1', port: 8080 }, { host: '127.0.0.1', port: 9090 })).toBe('http://localhost:9090')
    expect(followCaptureEndpoint('http://127.0.0.1:8081', { host: '127.0.0.1', port: 8080 }, { host: '127.0.0.1', port: 9090 })).toBe('http://127.0.0.1:8081')
    expect(followCaptureEndpoint('http://10.0.0.2:8080', { host: '127.0.0.1', port: 8080 }, { host: '127.0.0.1', port: 9090 })).toBe('http://10.0.0.2:8080')
    expect(followCaptureEndpoint('', { host: '127.0.0.1', port: 8080 }, { host: '127.0.0.1', port: 9090 })).toBe('')
  })

  it('reports CA readiness without changing the trust store', async () => {
    const child = new FakeChild()
    const exists = vi.fn((p: string) => p === '/addon.py' || p === '/ca.pem')
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists, readinessTimeoutMs: 100 })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080, caPath: '/ca.pem' })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    expect(proxy.status()).toMatchObject({ caPath: '/ca.pem', certReady: true })
  })

  // #220: trust is removed by the CA's identity, not by the name "mitmproxy"
  // that other tools' CAs share. The fixture's fingerprints were computed by
  // `openssl x509 -fingerprint`, independently of the code under test.
  it('reads the CA fingerprints from the PEM file', () => {
    expect(readCaFingerprint(join(__dirname, 'fixtures', 'test-ca-cert.pem'))).toEqual({
      sha1: '290738EC6DDE00236C0455DDAFF5B1DB3FC9EAD1',
      sha256: '7536FCB49A087CA888846DC8D3D6A1748CF02AC35C30A4E5EC1F68B09B1A96DC'
    })
    expect(readCaFingerprint('/definitely/not/here.pem')).toBeNull()
  })

  it('reports the fingerprint only while the CA file exists', async () => {
    const child = new FakeChild()
    let present = true
    const fp = { sha1: 'AA', sha256: 'BB' }
    const proxy = createProxy({
      spawn: vi.fn(() => child as never),
      exists: (p: string) => p === '/addon.py' || (p === '/ca.pem' && present),
      fingerprint: () => fp,
      readinessTimeoutMs: 100
    })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080, caPath: '/ca.pem' })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    expect(proxy.status()).toMatchObject({ certReady: true, caFingerprint: fp })
    present = false
    expect(proxy.status().certReady).toBe(false)
    expect(proxy.status().caFingerprint).toBeUndefined()
  })

  it('notifies listeners when a running proxy exits unexpectedly', async () => {
    const child = new FakeChild()
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100 })
    const transitions: string[] = []
    proxy.onStatusChange((next, previous) => transitions.push(`${previous.state}->${next.state}`))
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    child.exitCode = 3
    child.emit('exit', 3, null)
    expect(transitions).toContain('running->failed')
  })

  // A restart is a stop and a start, and the signal the stop sends is not
  // acted on instantly: the replacement can be up and `running` before the
  // old child's `exit` is delivered. That late event used to be allowed to
  // speak for the status, so it rewrote the new proxy's `running` to
  // `failed` — with the OLD process's output as the reason, which for one
  // that had come up cleanly was its own readiness line. The capture was
  // working; the only thing wrong was what the app said about it.
  it('does not let a replaced child report a failure for the one that replaced it', async () => {
    // `kill()` on the stock fake emits `exit` synchronously, which is the one
    // case this race cannot happen in.
    class LingeringChild extends FakeChild {
      kill(): boolean { this.killed = true; return true }
    }
    const first = new LingeringChild()
    const second = new LingeringChild()
    const queue: LingeringChild[] = [first, second]
    const proxy = createProxy({
      spawn: vi.fn(() => queue.shift() as never), exists: () => true, readinessTimeoutMs: 100
    })

    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    first.stderr.emit('data', Buffer.from('HTTP(S) proxy server listening at 127.0.0.1:8080'))
    await started
    expect(proxy.status().state).toBe('running')

    proxy.stop()
    const restarted = proxy.start({ addonPath: '/addon.py', port: 8081 })
    second.stderr.emit('data', Buffer.from('HTTP(S) proxy server listening at 127.0.0.1:8081'))
    await restarted
    expect(proxy.status()).toMatchObject({ state: 'running', url: 'http://127.0.0.1:8081' })

    first.exitCode = 0
    first.emit('exit', null, 'SIGTERM')
    expect(proxy.status()).toMatchObject({ state: 'running', url: 'http://127.0.0.1:8081' })
    expect(proxy.status().error).toBeUndefined()
  })

  it('reaches running after its owned probe succeeds', async () => {
    const child = new FakeChild()
    const proxy = createProxy({
      spawn: vi.fn(() => child as never),
      exists: () => true,
      readinessTimeoutMs: 100
    })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    expect(proxy.status().state).toBe('starting')
    child.stderr.emit('data', Buffer.from('HTTP(S) proxy server listening at 127.0.0.1:8080'))
    await expect(started).resolves.toMatchObject({ state: 'running', pid: 4242 })
  })

  it('keeps a cold-starting process pending past five seconds until it announces readiness', async () => {
    vi.useFakeTimers()
    const child = new FakeChild()
    let ready = false
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists: () => true, probe: async () => ready })
    try {
      const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
      await vi.advanceTimersByTimeAsync(6_000)
      expect(proxy.status().state).toBe('starting')
      expect(child.killed).toBe(false)
      ready = true
      child.stderr.emit('data', Buffer.from('HTTP(S) proxy server listening at 127.0.0.1:8080'))
      await expect(started).resolves.toMatchObject({ state: 'running' })
    } finally { proxy.stop(); vi.useRealTimers() }
  })

  it('fails a live process whose owned probe never succeeds and stops only that child', async () => {
    vi.useFakeTimers()
    const child = new FakeChild()
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100, probe: async () => false })
    try {
      const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
      child.stderr.emit('data', Buffer.from('loading addon'))
      await vi.advanceTimersByTimeAsync(100)
      await expect(started).resolves.toMatchObject({ state: 'failed', url: null, error: expect.stringMatching(/readiness/i) })
      expect(child.killed).toBe(true)
    } finally { proxy.stop(); vi.useRealTimers() }
  })

  it('ignores even readiness-looking output when the owned probe fails', async () => {
    const child = new FakeChild()
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100, probe: async () => false })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    child.stderr.emit('data', Buffer.from('HTTP(S) proxy server listening at 127.0.0.1:8080'))
    expect(proxy.status().state).toBe('starting')
    await expect(started).resolves.toMatchObject({ state: 'failed' })
    expect(child.killed).toBe(true)
  })

  it('accepts a healthy owned proxy even when console output is buffered', async () => {
    const child = new FakeChild()
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists: () => true })
    await expect(proxy.start({ addonPath: '/addon.py', port: 8080 })).resolves.toMatchObject({ state: 'running' })
    proxy.stop()
  })

  it('does not let an old readiness response promote a restarted process', async () => {
    const first = new FakeChild(), second = new FakeChild()
    second.pid = 4343
    const queue = [first, second]
    const pending: Array<(ready: boolean) => void> = []
    const probe = vi.fn((_url: string, _token: string) => new Promise<boolean>(resolve => pending.push(resolve)))
    const spawn = vi.fn(() => queue.shift() as never)
    const proxy = createProxy({ spawn, exists: () => true, probe })
    const one = proxy.start({ addonPath: '/addon.py', port: 8080 })
    proxy.stop()
    await expect(one).resolves.toMatchObject({ state: 'stopped' })
    const two = proxy.start({ addonPath: '/addon.py', port: 8080 })
    expect(probe.mock.calls[0][1]).not.toBe(probe.mock.calls[1][1])
    pending[0](true)
    await Promise.resolve(); await Promise.resolve()
    expect(proxy.status().state).toBe('starting')
    pending[1](true)
    await expect(two).resolves.toMatchObject({ state: 'running', pid: 4343 })
    proxy.stop()
  })

  it('can retry after a synchronous launch error', async () => {
    const child = new FakeChild()
    const spawn = vi.fn().mockImplementationOnce(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }).mockReturnValue(child)
    const proxy = createProxy({ spawn, exists: () => true })
    await expect(proxy.start({ addonPath: '/addon.py', port: 8080 })).resolves.toMatchObject({ state: 'unavailable' })
    await expect(proxy.start({ addonPath: '/addon.py', port: 8080 })).resolves.toMatchObject({ state: 'running' })
    proxy.stop()
  })

  it('reports an unavailable binary and does not pretend to run', async () => {
    const proxy = createProxy({
      spawn: vi.fn(() => { throw Object.assign(new Error('spawn mitmdump ENOENT'), { code: 'ENOENT' }) }),
      exists: () => true,
      readinessTimeoutMs: 10
    })
    await expect(proxy.start({ addonPath: '/addon.py', port: 8080 })).resolves.toMatchObject({
      state: 'unavailable'
    })
    expect(proxy.status().error).toMatch(/mitmdump/i)
  })

  it('retains an early-exit reason and stops only its owned child', async () => {
    const child = new FakeChild()
    const proxy = createProxy({
      spawn: vi.fn(() => child as never),
      exists: () => true,
      readinessTimeoutMs: 100
    })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    child.stderr.emit('data', Buffer.from('Address already in use'))
    child.exitCode = 1
    child.emit('exit', 1, null)
    await expect(started).resolves.toMatchObject({ state: 'failed' })
    expect(proxy.status().error).toMatch(/Address already in use/)
    expect(proxy.stop().state).toBe('stopped')
    expect(child.killed).toBe(false)
  })

  it('kills its live child on stop', async () => {
    const child = new FakeChild()
    const proxy = createProxy({
      spawn: vi.fn(() => child as never),
      exists: () => true,
      readinessTimeoutMs: 100
    })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    expect(proxy.stop()).toMatchObject({ state: 'stopped' })
    expect(child.killed).toBe(true)
  })

  // A project switch stops A's proxy, and a start for B can follow within milliseconds.
  // mitmdump holds the port until it has exited, so the start's port preflight
  // found it held — by our own outgoing process — and B recorded no HTTP.
  it('is released only once the stopped child has exited', async () => {
    class LingeringChild extends FakeChild {
      kill(): boolean { this.killed = true; return true }
    }
    const child = new LingeringChild()
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100 })
    await expect(proxy.released(50)).resolves.toBeUndefined()
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    proxy.stop()
    let released = false
    const waiting = proxy.released(10_000).then(() => { released = true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(released).toBe(false)
    child.exitCode = 0
    child.emit('exit', null, 'SIGTERM')
    await waiting
    expect(released).toBe(true)
  })

  it('stops waiting for a child that never exits', async () => {
    class StuckChild extends FakeChild {
      kill(): boolean { this.killed = true; return true }
    }
    const child = new StuckChild()
    const proxy = createProxy({ spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100 })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    proxy.stop()
    await expect(proxy.released(30)).resolves.toBeUndefined()
  })

  // #291: a kill on Windows is TerminateProcess, so the addon never ran its
  // shutdown hook and whatever its queue held was lost unrecorded. A graceful
  // stop asks the addon itself, with a secret only this child was given, and
  // kills only when the answer is a refusal or the grace runs out.
  describe('a graceful stop', () => {
    class AskedChild extends FakeChild {
      env: Record<string, string | undefined> = {}
      kill(): boolean { this.killed = true; return true }
      leave(): void { this.exitCode = 0; this.emit('exit', 0, null) }
    }
    async function running(requestStop: (url: string, token: string) => Promise<number | null>, stopGraceMs = 1_000) {
      const child = new AskedChild()
      const proxy = createProxy({
        spawn: vi.fn((_cmd: string, _args: string[], options: { env: Record<string, string | undefined> }) => {
          child.env = options.env
          return child as never
        }) as never,
        exists: () => true, readinessTimeoutMs: 100, requestStop, stopGraceMs
      })
      const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
      child.stderr.emit('data', Buffer.from('proxy server listening'))
      await started
      return { child, proxy }
    }

    it('asks the addon with its own control token and does not kill a child that is leaving', async () => {
      const requestStop = vi.fn(async () => 202)
      const { child, proxy } = await running(requestStop)
      const token = child.env.REDLOG_PROXY_CONTROL_TOKEN
      expect(token).toMatch(/^[0-9a-f]{64}$/)
      expect(token).not.toBe(child.env.REDLOG_PROXY_READY_TOKEN)
      expect(proxy.stop({ graceful: true })).toMatchObject({ state: 'stopped' })
      expect(requestStop).toHaveBeenCalledWith('http://127.0.0.1:8080', token)
      let released = false
      const waiting = proxy.released(10_000).then(() => { released = true })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(released).toBe(false)
      expect(child.killed).toBe(false)
      child.leave()
      await waiting
      expect(child.killed).toBe(false)
    })

    it('kills at once when the addon refuses, as an addon without the stop path does', async () => {
      const { child, proxy } = await running(async () => 404)
      proxy.stop({ graceful: true })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(child.killed).toBe(true)
    })

    it('kills when the grace runs out, including when the request got no answer', async () => {
      const { child, proxy } = await running(async () => null, 30)
      proxy.stop({ graceful: true })
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(child.killed).toBe(false)
      const kill = vi.spyOn(child, 'kill')
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(child.killed).toBe(true)
      // A SIGTERM would only ask again for the shutdown it is already in.
      expect(kill).toHaveBeenCalledWith('SIGKILL')
    })

    it('kills a child still inside its grace when the app then quits', async () => {
      const { child, proxy } = await running(async () => null, 60_000)
      proxy.stop({ graceful: true })
      expect(child.killed).toBe(false)
      proxy.stop()
      expect(child.killed).toBe(true)
      child.leave()
    })

    it('still kills at once when not asked to be graceful', async () => {
      const requestStop = vi.fn(async () => 202)
      const { child, proxy } = await running(requestStop)
      proxy.stop()
      expect(child.killed).toBe(true)
      expect(requestStop).not.toHaveBeenCalled()
    })
  })

  it('does not turn a cancelled startup into a failed state', async () => {
    const child = new FakeChild()
    const proxy = createProxy({
      spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100
    })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    expect(proxy.stop().state).toBe('stopped')
    await expect(started).resolves.toMatchObject({ state: 'stopped' })
    expect(proxy.status().state).toBe('stopped')
  })

  it('drops readiness when the running child exits', async () => {
    const child = new FakeChild()
    const proxy = createProxy({
      spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100
    })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    child.stderr.emit('data', Buffer.from('fatal runtime error'))
    child.exitCode = 2
    child.emit('exit', 2, null)
    expect(proxy.status()).toMatchObject({ state: 'failed', url: null })
    expect(proxy.status().error).toMatch(/fatal runtime error/)
  })
})

// The capture endpoint is host AND port. It was port alone, with 127.0.0.1
// written into the mitmdump args, the advertised URL and the matcher, so the
// proxy could only ever be reached from the machine RedLog runs on — which
// rules out a victim VM, a phone, a container, and (on Windows) a NAT'd WSL
// distro, while RedLog offers WSL shells in its own picker.
describe('the capture endpoint is host and port', () => {
  it('binds the host it was given, and advertises that address', async () => {
    expect(buildManagedProxyArgs('/a.py', 9090, '0.0.0.0')).toEqual([
      '--listen-host', '0.0.0.0', '--listen-port', '9090',
      '--set', 'block_global=false', '-s', '/a.py'
    ])
    expect(managedProxyUrl({ host: '10.0.0.2', port: 9090 })).toBe('http://10.0.0.2:9090')
    // A bare IPv6 address needs brackets to be a URL at all.
    expect(managedProxyUrl({ host: '::1', port: 9090 })).toBe('http://[::1]:9090')
  })

  it('still defaults to loopback when no host is given', () => {
    expect(buildManagedProxyArgs('/a.py', 9090)).toContain('127.0.0.1')
  })

  it('knows its own proxy at a non-loopback address', () => {
    const lan = { host: '10.0.0.2', port: 9090 }
    expect(isManagedProxy('http://10.0.0.2:9090', lan)).toBe(true)
    expect(isManagedProxy('http://127.0.0.1:9090', lan)).toBe(false)
    // Loopback spellings stay interchangeable.
    expect(isManagedProxy('http://localhost:9090', { host: '127.0.0.1', port: 9090 })).toBe(true)
  })

  it('moves the browser proxy when the host moves, and leaves the operator\'s own alone', () => {
    const from = { host: '127.0.0.1', port: 9090 }
    const to = { host: '10.0.0.2', port: 9090 }
    expect(followCaptureEndpoint('http://127.0.0.1:9090', from, to)).toBe('http://10.0.0.2:9090')
    expect(followCaptureEndpoint('http://localhost:9090', from, to)).toBe('http://10.0.0.2:9090')
    // Someone else's proxy — Burp, a remote one — is used as typed.
    expect(followCaptureEndpoint('http://127.0.0.1:8080', from, to)).toBe('http://127.0.0.1:8080')
  })

  it('tells loopback from an address the engagement network can reach', () => {
    for (const h of ['127.0.0.1', 'localhost', '::1', '[::1]', ' LOCALHOST ']) {
      expect(isLoopbackHost(h)).toBe(true)
    }
    for (const h of ['0.0.0.0', '10.0.0.2', '192.168.1.5', 'redlog.local']) {
      expect(isLoopbackHost(h)).toBe(false)
    }
  })

  // #226: start HTTP capture, then launch the capture browser — which starts
  // capture again, because that is how it guarantees the proxy is up before
  // pointing a browser at it — and the operator was told
  // `127.0.0.1:6661 is already in use by python.exe (PID …)`, naming RedLog's
  // own mitmdump as the intruder. The browser never launched.
  describe('proxyAlreadyOn', () => {
    const endpoint = { host: '127.0.0.1', port: 6661 }

    it('recognises our own proxy so the port probe is not asked about us', () => {
      expect(proxyAlreadyOn({ state: 'running', url: 'http://127.0.0.1:6661' }, endpoint)).toBe(true)
      // Loopback spellings are interchangeable, as everywhere else here.
      expect(proxyAlreadyOn({ state: 'running', url: 'http://localhost:6661' }, endpoint)).toBe(true)
    })

    it('counts `starting`, because probing then races the bind we are waiting on', () => {
      expect(proxyAlreadyOn({ state: 'starting', url: 'http://127.0.0.1:6661' }, endpoint)).toBe(true)
    })

    it('does not swallow a port a stranger holds', () => {
      // Nothing of ours is up, so Burp on that port must still be named.
      for (const state of ['stopped', 'failed', 'unavailable']) {
        expect(proxyAlreadyOn({ state, url: null }, endpoint), state).toBe(false)
      }
      // Running, but somewhere else: the operator moved the port in Settings
      // and is asking about the new one, where nothing of ours is yet.
      expect(proxyAlreadyOn({ state: 'running', url: 'http://127.0.0.1:8080' }, endpoint)).toBe(false)
      expect(proxyAlreadyOn({ state: 'running', url: 'http://10.0.0.2:6661' }, endpoint)).toBe(false)
      // Running with no URL says nothing about which endpoint it is on.
      expect(proxyAlreadyOn({ state: 'running', url: null }, endpoint)).toBe(false)
    })
  })
})

// A start that fails before `start()` is reached has to reach the status.
//
// The caller does its own preflight — the addon must exist, a project must be
// open, the port must be free — and each of those returned a failed status
// object that nothing recorded. `status()` reports the snapshot, so every
// surface polling it read `stopped`: not "tried and could not", but "nothing
// has been tried". The operator acts on those differently.
//
// It was survivable while starting capture was a button. It stopped being
// survivable when capture took itself up at project open (since removed), because
// a port already in use then meant an engagement that records no HTTP and never
// said why — observed on a real run, where that start returned
// `127.0.0.1:6661 is already in use` and the strip said stopped for the rest
// of the session.
describe('a failure that never reached start()', () => {
  it('puts the reason in the status, not just in the return value', () => {
    const proxy = createProxy({ spawn: vi.fn(), exists: () => true })
    expect(proxy.status()).toMatchObject({ state: 'stopped' })

    const returned = proxy.noteStartFailure('127.0.0.1:6661 is already in use.')
    expect(returned).toMatchObject({ state: 'failed', url: null })
    expect(proxy.status()).toMatchObject({
      state: 'failed',
      url: null,
      error: '127.0.0.1:6661 is already in use.'
    })
  })

  it('tells the listeners, so a live surface does not wait for its next poll', () => {
    const proxy = createProxy({ spawn: vi.fn(), exists: () => true })
    const seen: string[] = []
    proxy.onStatusChange((next) => seen.push(next.state))
    proxy.noteStartFailure('no addon')
    expect(seen).toEqual(['failed'])
  })

  it('never overwrites a running proxy', async () => {
    // A preflight that fails while the thing is up is the preflight being
    // wrong, not the proxy stopping — and reporting `failed` over a working
    // capture would be the same lie in the other direction.
    const child = new FakeChild()
    const proxy = createProxy({
      spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100
    })
    const started = proxy.start({ addonPath: '/addon.py', port: 8080 })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    expect(proxy.status()).toMatchObject({ state: 'running' })

    proxy.noteStartFailure('No project open')
    expect(proxy.status()).toMatchObject({ state: 'running' })
  })

  it('can be cleared by a later successful start', async () => {
    // The failure is a fact about the last attempt, not a latch.
    const child = new FakeChild()
    const proxy = createProxy({
      spawn: vi.fn(() => child as never), exists: () => true, readinessTimeoutMs: 100
    })
    proxy.noteStartFailure('127.0.0.1:6661 is already in use.', { code: 'port-in-use', address: '127.0.0.1:6661', holder: null })
    expect(proxy.status()).toMatchObject({ state: 'failed', errorReason: { code: 'port-in-use', address: '127.0.0.1:6661' } })

    const started = proxy.start({ addonPath: '/addon.py', port: 8081 })
    child.stderr.emit('data', Buffer.from('proxy server listening'))
    await started
    expect(proxy.status()).toMatchObject({ state: 'running' })
    expect(proxy.status().error, 'the old reason outlived the attempt it describes').toBeUndefined()
    expect(proxy.status().errorReason).toBeUndefined()
  })
})
