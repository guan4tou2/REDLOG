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
  dir: ''
}))
vi.mock('electron', () => ({ screen: {}, desktopCapturer: {}, clipboard: {}, nativeImage: {} }))
vi.mock('../src/core/ingest', () => ({
  ingestEvent: (type: string, data: Record<string, unknown>, opts: Record<string, unknown>) => { h.events.push({ type, data, opts }); return { id: 'e1' } }
}))
vi.mock('../src/core/db/index', () => ({ getProjectDir: () => h.dir, dbGeneration: () => 0, dbReadOnly: () => false }))
vi.mock('../src/core/capture-health', () => ({ noteCaptureError: () => {}, clearCaptureError: () => {} }))

type Img = { isEmpty: () => boolean; getSize: () => { width: number; height: number }; toJPEG: (q: number) => Buffer }
const image = (bytes: number, w = 640, h2 = 480): Img => ({ isEmpty: () => bytes === 0, getSize: () => ({ width: w, height: h2 }), toJPEG: () => Buffer.alloc(bytes, 7) })

async function agent(img: Img | null): Promise<InstanceType<typeof import('../src/main/services/screenshot-agent').ScreenshotAgent>> {
  const { ScreenshotAgent } = await import('../src/main/services/screenshot-agent')
  const a = new ScreenshotAgent(() => ({ state: 'granted' }) as never, async () => img as never)
  a.configure({ identity: { engagementId: 'ENG', operatorId: 'op' } as never })
  return a
}

beforeEach(() => { h.events = []; h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-paste-')) })
afterEach(() => { fs.rmSync(h.dir, { recursive: true, force: true }) })

describe('pasting an image', () => {
  it('writes it into the project, hashes it and records it as a pasted screenshot', async () => {
    const reply = await (await agent(image(2048))).importClipboardImage('t-1')
    expect(reply.ok).toBe(true)
    const file = (reply as { filePath: string }).filePath
    expect(path.dirname(file)).toBe(path.join(h.dir, 'screenshots'))
    const bytes = fs.readFileSync(file)
    expect(h.events).toHaveLength(1)
    const [evt] = h.events
    expect(evt.type).toBe('screenshot')
    expect(evt.data).toMatchObject({ trigger: 'paste', size: 2048, width: 640, height: 480, filePath: file })
    expect(evt.data.sha256).toBe(crypto.createHash('sha256').update(bytes).digest('hex'))
    expect(evt.data).not.toHaveProperty('held_for_marker')
    // The operator's selected target, as for a manual capture.
    expect(evt.opts).toMatchObject({ targetId: 't-1', targetVia: 'operator-selected' })
  })

  it('stores nothing when the clipboard holds no image, an empty one, or one over 50 MB', async () => {
    expect(await (await agent(null)).importClipboardImage()).toEqual({ ok: false, reason: 'no-image' })
    expect(await (await agent(image(0))).importClipboardImage()).toEqual({ ok: false, reason: 'no-image' })
    expect(await (await agent(image(50 * 1024 * 1024 + 1))).importClipboardImage()).toEqual({ ok: false, reason: 'too-large' })
    expect(h.events).toHaveLength(0)
    expect(fs.existsSync(path.join(h.dir, 'screenshots'))).toBe(false)
  })
})
