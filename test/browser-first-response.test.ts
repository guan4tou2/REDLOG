import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { settleLaunch, FIRST_RESPONSE_TIMEOUT_MS } from '../src/main/services/browser-first-response'
import type { LaunchResult } from '../src/main/services/browser-launcher'

// #109: a started capture browser is judged by its first answer on the pipe.
// The fake pipe stands in for Chrome on fds 3 (RedLog writes) and 4 (it writes).

const STARTED: LaunchResult = { ok: true, pid: 4242, binary: '/chrome', args: [], profileDir: '/p' }

function fakeBrowser() {
  const input = new PassThrough()
  const output = new PassThrough()
  const written: Array<{ id: number; method: string }> = []
  let buf = ''
  input.on('data', (c: Buffer) => {
    buf += c.toString('utf8')
    let end: number
    while ((end = buf.indexOf('\0')) >= 0) { written.push(JSON.parse(buf.slice(0, end))); buf = buf.slice(end + 1) }
  })
  const exits = new EventEmitter()
  return {
    pipe: { input, output },
    written,
    reply: (msg: Record<string, unknown>): void => { output.write(JSON.stringify(msg) + '\0') },
    exit: (): void => { exits.emit('exit') },
    onExit: (cb: () => void): (() => void) => { exits.on('exit', cb); return () => exits.off('exit', cb) },
    exitListeners: (): number => exits.listenerCount('exit')
  }
}

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms))

afterEach(() => { vi.useRealTimers() })

describe('settleLaunch: the first answer decides the launch', () => {
  it('asks Browser.getVersion on the pipe and reports the product it names', async () => {
    const b = fakeBrowser()
    const settled = settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 1000 })
    await tick()
    expect(b.written).toEqual([{ id: 1, method: 'Browser.getVersion' }])
    b.reply({ id: 1, result: { product: 'Chrome/158.0.8127.108', protocolVersion: '1.3' } })
    expect(await settled).toMatchObject({ ok: true, transport: 'pipe', product: 'Chrome/158.0.8127.108', pid: 4242, binary: '/chrome' })
    expect((await settled).unrecorded).toBeUndefined()
  })

  it('reads a reply that arrives in pieces and behind other messages', async () => {
    const b = fakeBrowser()
    const settled = settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 1000 })
    const bytes = Buffer.from(
      JSON.stringify({ method: 'Target.targetCreated', params: {} }) + '\0' +
      JSON.stringify({ id: 1, result: { product: 'Edg/160' } }) + '\0'
    )
    b.pipe.output.write(bytes.subarray(0, 40))
    b.pipe.output.write(bytes.subarray(40))
    expect(await settled).toMatchObject({ transport: 'pipe', product: 'Edg/160' })
  })

  it('counts a launch whose browser never answers as started, but unrecorded', async () => {
    const b = fakeBrowser()
    const r = await settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 30 })
    expect(r).toMatchObject({ ok: true, transport: 'none', reason: 'no_answer', unrecorded: true, pid: 4242 })
    expect(r.product).toBeUndefined()
  })

  it('waits ten seconds by default', async () => {
    expect(FIRST_RESPONSE_TIMEOUT_MS).toBe(10_000)
    vi.useFakeTimers()
    const b = fakeBrowser()
    let result: LaunchResult | null = null
    void settleLaunch(STARTED, b.pipe, { onExit: b.onExit }).then((r) => { result = r })
    await vi.advanceTimersByTimeAsync(FIRST_RESPONSE_TIMEOUT_MS - 1)
    expect(result).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toMatchObject({ ok: true, transport: 'none', unrecorded: true })
  })

  it('fails the launch when the browser ends before it answers', async () => {
    const b = fakeBrowser()
    const settled = settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 1000 })
    b.exit()
    const r = await settled
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/ended/)
    expect(r.transport).toBeUndefined()
    expect(r.pid).toBeUndefined()
  })

  it('is not moved by an answer that comes after the timeout', async () => {
    const b = fakeBrowser()
    const r = await settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 20 })
    b.reply({ id: 1, result: { product: 'Chrome/158' } })
    await tick()
    expect(r).toMatchObject({ transport: 'none', unrecorded: true })
    expect(b.pipe.output.listenerCount('data')).toBe(0)
  })

  it('is not moved by an exit after an answer, and no longer listens for one', async () => {
    const b = fakeBrowser()
    const settled = settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 1000 })
    b.reply({ id: 1, result: { product: 'Chrome/158' } })
    const r = await settled
    expect(b.exitListeners()).toBe(0)
    b.exit()
    expect(r).toMatchObject({ ok: true, transport: 'pipe' })
  })

  it('is not moved by an answer after the browser has ended', async () => {
    const b = fakeBrowser()
    const settled = settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 1000 })
    b.exit()
    b.reply({ id: 1, result: { product: 'Chrome/158' } })
    expect((await settled).ok).toBe(false)
    expect(b.pipe.output.listenerCount('data')).toBe(0)
  })

  it('clears its timer and subscription whichever way it settles', async () => {
    vi.useFakeTimers()
    const b = fakeBrowser()
    const settled = settleLaunch(STARTED, b.pipe, { onExit: b.onExit })
    expect(vi.getTimerCount()).toBe(1)
    b.reply({ id: 1, result: { product: 'Chrome/158' } })
    await vi.advanceTimersByTimeAsync(0)
    await settled
    expect(vi.getTimerCount()).toBe(0)
    expect(b.exitListeners()).toBe(0)
  })

  it('ignores replies to other ids and lines that are not JSON', async () => {
    const b = fakeBrowser()
    const settled = settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 40 })
    b.pipe.output.write('not json\0')
    b.reply({ id: 2, result: { product: 'Other' } })
    expect(await settled).toMatchObject({ transport: 'none', reason: 'no_answer' })
  })

  it('survives a pipe that errors on write, which would otherwise end the process', async () => {
    const b = fakeBrowser()
    const settled = settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 1000 })
    expect(() => b.pipe.input.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).not.toThrow()
    b.exit()
    expect((await settled).ok).toBe(false)
  })

  it('survives a pipe whose write throws, and lets the timeout speak', async () => {
    const b = fakeBrowser()
    b.pipe.input.write = (): boolean => { throw new Error('write after end') }
    const r = await settleLaunch(STARTED, b.pipe, { onExit: b.onExit, timeoutMs: 20 })
    expect(r).toMatchObject({ ok: true, transport: 'none', reason: 'no_answer', unrecorded: true })
  })

  it('treats no pipe as the operator\'s choice: none, disabled, nothing to warn about', async () => {
    const b = fakeBrowser()
    const r = await settleLaunch(STARTED, null, { onExit: b.onExit })
    expect(r).toMatchObject({ ok: true, transport: 'none', reason: 'disabled' })
    expect(r.unrecorded).toBeUndefined()
    expect(b.exitListeners()).toBe(0)
  })

  it('passes a failed launch through untouched', async () => {
    const b = fakeBrowser()
    const failed: LaunchResult = { ok: false, error: 'No Chromium-based browser found.' }
    expect(await settleLaunch(failed, b.pipe, { onExit: b.onExit })).toBe(failed)
    expect(b.written).toEqual([])
  })
})
