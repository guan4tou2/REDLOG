import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

// A2: an image pasted with ⌘V / Ctrl+V becomes a screenshot of the project —
// a file in its screenshots folder, its SHA-256, and a `screenshot` event,
// which is how every screenshot enters the chain. Main reads the clipboard
// itself; nothing is stored when it holds no image or one that is too large.

const h = vi.hoisted(() => ({
  events: [] as Array<{ type: string; data: Record<string, unknown>; opts: Record<string, unknown> }>,
  dir: '',
  gen: 0,
  ro: false,
  notes: [] as Array<{ source: string; message: string; kind?: string; ref?: string; cause?: string }>
}))
vi.mock('electron', () => ({ screen: {}, desktopCapturer: {}, clipboard: {}, nativeImage: {} }))
vi.mock('../src/core/ingest', () => ({
  ingestEvent: (type: string, data: Record<string, unknown>, opts: Record<string, unknown>) => { h.events.push({ type, data, opts }); return { id: 'e1' } }
}))
vi.mock('../src/core/db/index', () => ({ getProjectDir: () => h.dir, dbGeneration: () => h.gen, dbReadOnly: () => h.ro }))
vi.mock('../src/core/capture-health', () => ({
  noteCaptureError: (source: string, err: unknown, opts: { kind?: string; ref?: string; cause?: string } = {}) => { h.notes.push({ source, message: err instanceof Error ? err.message : String(err), ...opts }) },
  clearCaptureError: () => {},
  getCaptureError: () => undefined
}))

type Img = { isEmpty: () => boolean; getSize: () => { width: number; height: number }; toJPEG: (q: number) => Buffer }
// Each image a new buffer, so a test can see it zeroed.
const made: Buffer[] = []
const image = (bytes: number, w = 640, h2 = 480): Img => ({ isEmpty: () => bytes === 0, getSize: () => ({ width: w, height: h2 }), toJPEG: () => { const b = Buffer.alloc(bytes, 7); made.push(b); return b } })

async function agent(img: Img | null): Promise<InstanceType<typeof import('../src/main/services/screenshot-agent').ScreenshotAgent>> {
  const { ScreenshotAgent } = await import('../src/main/services/screenshot-agent')
  const a = new ScreenshotAgent(() => ({ state: 'granted' }) as never, async () => img as never)
  a.configure({ identity: { engagementId: 'ENG', operatorId: 'op' } as never })
  return a
}

beforeEach(() => {
  // A new database for each test, as a project open is: the generation only
  // goes up. Reset to 0, a write a test left in flight (one cut by a close)
  // matched the next test's database again and landed in its events.
  h.events = []; h.gen++; h.ro = false; h.notes = []; made.length = 0
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-paste-'))
  // Only the Undo window's timer is faked; file writes and vi.waitFor run as usual.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => { vi.useRealTimers(); fs.rmSync(h.dir, { recursive: true, force: true }) })

const UNDO_MS = 5000
const files = (): string[] => { try { return fs.readdirSync(path.join(h.dir, 'screenshots')) } catch { return [] } }
const token = (reply: Awaited<ReturnType<InstanceType<typeof import('../src/main/services/screenshot-agent').ScreenshotAgent>['importClipboardImage']>>): string => {
  if (!reply.ok) throw new Error(`paste refused: ${reply.reason}`)
  return reply.token
}

describe('pasting an image', () => {
  it('waits five seconds in memory, then writes it, hashes it and records it as a pasted screenshot', async () => {
    const a = await agent(image(2048))
    const pastedAt = Date.now()
    const reply = await a.importClipboardImage('t-1')
    expect(reply).toMatchObject({ ok: true, undoMs: UNDO_MS })
    token(reply)
    // Inside the window nothing is on disk or in the chain: a crash or an
    // export now finds no trace of it.
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1)
    expect(files()).toEqual([])
    expect(h.events).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(h.events).toHaveLength(1), { timeout: 5000 })
    const [evt] = h.events
    const file = evt.data.filePath as string
    expect(path.dirname(file)).toBe(path.join(h.dir, 'screenshots'))
    const bytes = fs.readFileSync(file)
    expect(evt.type).toBe('screenshot')
    expect(evt.data).toMatchObject({ trigger: 'paste', size: 2048, width: 640, height: 480, filePath: file })
    expect(evt.data.sha256).toBe(crypto.createHash('sha256').update(bytes).digest('hex'))
    expect(evt.data).not.toHaveProperty('held_for_marker')
    // Written after the window; the row says when it was pasted.
    expect(evt.data.captured_at).toBeGreaterThanOrEqual(pastedAt)
    expect(evt.data.captured_at).toBeLessThanOrEqual(pastedAt + 1000)
    // The operator's selected target, as for a manual capture.
    expect(evt.opts).toMatchObject({ targetId: 't-1', targetVia: 'operator-selected' })
    expect(made[0].every((b) => b === 0)).toBe(true)
    expect(a.pendingPasteCount()).toBe(0)
  })

  it('Undo inside the window writes nothing, ever, and zeroes the image', async () => {
    const a = await agent(image(2048))
    const t = token(await a.importClipboardImage())
    expect(a.discardPaste(t)).toEqual({ ok: true })
    expect(made[0].every((b) => b === 0)).toBe(true)
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2)
    expect(files()).toEqual([])
    expect(h.events).toHaveLength(0)
    // Taken back once; the token is spent.
    expect(a.discardPaste(t)).toEqual({ ok: false, reason: 'unknown' })
  })

  it('refuses an Undo too late, of another project, of a token never given, or of no string', async () => {
    const a = await agent(image(2048))
    const late = token(await a.importClipboardImage())
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(h.events).toHaveLength(1), { timeout: 5000 })
    expect(a.discardPaste(late)).toEqual({ ok: false, reason: 'unknown' })

    const other = token(await a.importClipboardImage())
    h.gen++ // another project is open now
    expect(a.discardPaste(other)).toEqual({ ok: false, reason: 'unknown' })
    expect(a.discardPaste('f'.repeat(32))).toEqual({ ok: false, reason: 'unknown' })
    expect(a.discardPaste(undefined)).toEqual({ ok: false, reason: 'unknown' })
    expect(a.discardPaste({ token: other })).toEqual({ ok: false, reason: 'unknown' })
    // The paste of the other project is not written into this one.
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(h.events).toHaveLength(1)
  })

  it('a project archived inside the window gets nothing written', async () => {
    const a = await agent(image(2048))
    token(await a.importClipboardImage())
    h.ro = true
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(files()).toEqual([])
    expect(h.events).toHaveLength(0)
    expect(made[0].every((b) => b === 0)).toBe(true)
  })

  it('a paste in an archived project is refused at once', async () => {
    h.ro = true
    expect(await (await agent(image(2048))).importClipboardImage()).toEqual({ ok: false, reason: 'failed' })
    expect(made).toHaveLength(0)
  })

  // Close, switch and quit run stopProject, which writes what still waits
  // while the database is open: synchronously, no Undo came.
  it('writes every waiting paste synchronously before the project closes', async () => {
    const a = await agent(image(2048))
    token(await a.importClipboardImage('t-1'))
    token(await a.importClipboardImage())
    a.commitPendingPastesSync()
    expect(h.events).toHaveLength(2) // no await between the call and this line
    expect(files()).toHaveLength(2)
    expect(h.events[0].data).toMatchObject({ trigger: 'paste' })
    expect(h.events[0].data.captured_at).toEqual(expect.any(Number))
    expect(h.events[0].opts).toMatchObject({ targetId: 't-1', targetVia: 'operator-selected', bypassPause: true })
    expect(made.every((b) => b.every((x) => x === 0))).toBe(true)
    // The timers are gone with them: nothing is written twice.
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(h.events).toHaveLength(2)
  })

  it('at quit, a paste that can no longer be written is dropped and only counted', async () => {
    const a = await agent(image(2048))
    token(await a.importClipboardImage())
    token(await a.importClipboardImage())
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.ro = true
    a.commitPendingPastesSync()
    expect(h.events).toHaveLength(0)
    expect(files()).toEqual([])
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0][0])).toBe('[screenshot] 2 pasted image(s) were not written before the project closed')
    expect(made.every((b) => b.every((x) => x === 0))).toBe(true)
    log.mockRestore()
  })

  // Review of #424: the clipboard read waits, and a project switched during
  // it got the paste. The paste belongs to the project open when it was made.
  it('refuses a paste when the project changed during the clipboard read', async () => {
    const { ScreenshotAgent } = await import('../src/main/services/screenshot-agent')
    const a = new ScreenshotAgent(() => ({ state: 'granted' }) as never, async () => { h.gen++; return image(2048) as never })
    a.configure({ identity: { engagementId: 'ENG', operatorId: 'op' } as never })
    expect(await a.importClipboardImage()).toEqual({ ok: false, reason: 'project-changed' })
    expect(a.pendingPasteCount()).toBe(0)
    expect(made[0].every((b) => b === 0)).toBe(true)
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(files()).toEqual([])
    expect(h.events).toHaveLength(0)
  })

  it('captureNow writes nothing for a frame taken in another database', async () => {
    const a = await agent(null)
    const frame = { jpeg: Buffer.alloc(1024, 7), width: 10, height: 10, displayId: null, at: Date.now() }
    const generation = h.gen
    h.gen++ // switched after the frame was taken
    expect(await a.captureNow('paste', undefined, { frame, generation })).toBeNull()
    expect(files()).toEqual([])
    expect(h.events).toHaveLength(0)
    // The same frame in the database it was taken in is written.
    expect(await a.captureNow('paste', undefined, { frame, generation: h.gen })).toEqual(expect.any(String))
    expect(h.events).toHaveLength(1)
  })

  // Review of #424: one image over the 20 MB waiting cap on its own was
  // written at once while the reply offered an Undo that could only be late.
  it('saves one image over the waiting cap at once and offers no Undo', async () => {
    const a = await agent(image(25 * 1024 * 1024))
    const reply = await a.importClipboardImage('t-1')
    expect(reply).toEqual({ ok: true, undoMs: 0 })
    expect(h.events).toHaveLength(1)
    expect(h.events[0].data).toMatchObject({ trigger: 'paste', size: 25 * 1024 * 1024 })
    expect(h.events[0].data.captured_at).toEqual(expect.any(Number))
    expect(a.pendingPasteCount()).toBe(0)
    expect(made[0].every((b) => b === 0)).toBe(true)
  })

  // Follow-up to #424: the operator saw "Image pasted". A timed save that
  // fails is said through capture health, marked as a paste, for the toast.
  it('marks a timed save that failed as a paste failure, and a saved one not', async () => {
    const a = await agent(image(2048))
    token(await a.importClipboardImage())
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(h.events).toHaveLength(1), { timeout: 5000 })
    expect(h.notes.filter((n) => n.kind === 'paste')).toEqual([])

    const reply = await a.importClipboardImage()
    token(reply)
    h.ro = true // archived inside the window
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(h.notes.filter((n) => n.kind === 'paste')).toHaveLength(1), { timeout: 5000 })
    // Named by the paste's ref, which is not its token; the cause by name.
    const ref = reply.ok ? reply.ref : undefined
    expect(ref).toMatch(/^[0-9a-f]{16}$/)
    expect(ref).not.toBe(reply.ok ? reply.token : undefined)
    expect(h.notes.at(-1)).toEqual({ source: 'screenshot', kind: 'paste', ref, cause: 'read-only', message: 'A pasted screenshot was not saved: the project became read-only' })
    expect(h.events).toHaveLength(1)
  })

  it('a paste cut by a project switch is not reported as a save failure', async () => {
    const a = await agent(image(2048))
    token(await a.importClipboardImage())
    h.gen++
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(h.events).toHaveLength(0)
    expect(h.notes.filter((n) => n.kind === 'paste')).toEqual([])
  })

  // Follow-up to #424: a timed save still writing when the project closes is
  // cut by captureNow's generation check. It is in the dropped count now.
  it('counts a timed save still writing at close among the dropped', async () => {
    const a = await agent(image(2048))
    token(await a.importClipboardImage())
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    // The window closes and the write starts; the file write has not
    // returned when the project closes.
    vi.advanceTimersByTime(UNDO_MS)
    expect(a.pendingPasteCount()).toBe(0)
    a.commitPendingPastesSync()
    // A second close before the write settles does not count it again.
    a.commitPendingPastesSync()
    h.gen++ // the database closes
    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('[screenshot] 1 pasted image(s) were not written before the project closed')
    await vi.waitFor(() => expect(files()).toEqual([]), { timeout: 5000 })
    expect(h.events).toHaveLength(0)
    log.mockRestore()
  })

  it('holds at most three per project; a fourth writes the oldest at once', async () => {
    const a = await agent(image(1024))
    const tokens: string[] = []
    for (let i = 0; i < 4; i++) tokens.push(token(await a.importClipboardImage()))
    await vi.waitFor(() => expect(h.events).toHaveLength(1), { timeout: 5000 })
    expect(a.pendingPasteCount()).toBe(3)
    expect(a.discardPaste(tokens[0])).toEqual({ ok: false, reason: 'unknown' })
    expect(a.discardPaste(tokens[3])).toEqual({ ok: true })
  })

  it('holds at most 20 MB in all; past it the oldest is written at once', async () => {
    const a = await agent(image(12 * 1024 * 1024))
    const first = token(await a.importClipboardImage())
    const second = token(await a.importClipboardImage())
    await vi.waitFor(() => expect(h.events).toHaveLength(1), { timeout: 5000 })
    expect(a.pendingPasteCount()).toBe(1)
    expect(a.discardPaste(first)).toEqual({ ok: false, reason: 'unknown' })
    expect(a.discardPaste(second)).toEqual({ ok: true })
  })

  it('stores nothing when the clipboard holds no image, an empty one, or one over 50 MB', async () => {
    expect(await (await agent(null)).importClipboardImage()).toEqual({ ok: false, reason: 'no-image' })
    expect(await (await agent(image(0))).importClipboardImage()).toEqual({ ok: false, reason: 'no-image' })
    expect(await (await agent(image(50 * 1024 * 1024 + 1))).importClipboardImage()).toEqual({ ok: false, reason: 'too-large' })
    expect(h.events).toHaveLength(0)
    expect(fs.existsSync(path.join(h.dir, 'screenshots'))).toBe(false)
  })
})
