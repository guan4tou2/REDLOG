import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

// Optional periodic screenshots (owner ruling 2026-12-25 §3, revising ruling 7
// of 2026-11-12). Off by default; turned on only by `screenshot.periodic` with
// `enabled: true`. An old project file's `screenshot.intervalSec` (written
// before 2026-11-18) is not that switch, and must not start the timer after an
// upgrade. While recording is paused nothing is taken; a frame that looks like
// the last one is not stored again; the screenshot store's size cap is applied
// after each periodic frame. "Screenshot when a command ends" stays removed.

const h = vi.hoisted(() => ({
  events: [] as Array<{ type: string; data: Record<string, unknown>; opts: Record<string, unknown> }>,
  dir: '',
  paused: false,
  grabs: 0,
  /** The 9×8 BGRA bitmap the next frame downsamples to, and its JPEG byte. */
  bitmap: Buffer.alloc(288, 1),
  jpegByte: 7,
  /** Pause recording while the next grab is in flight. */
  pauseDuringGrab: false,
  /** The open database is an archived project's read-only handle. */
  readOnly: false,
  /** dbGeneration(): a project switch or close moves it. */
  gen: 0,
  /** Run while the next grab is in flight (a lock, a switch). */
  duringGrab: null as null | (() => void),
  /** Screen Recording permission. */
  access: 'granted' as string,
  /** The capture error noted last, as capture-health keeps it. */
  captureError: undefined as undefined | { at: number; message: string },
  /** Make the next grab throw. */
  failGrab: false,
  /** Free bytes on the project's volume; null is unreadable. */
  free: null as number | null
}))
const image = (): Record<string, unknown> => {
  const self: Record<string, unknown> = {
    toJPEG: () => Buffer.alloc(2048, h.jpegByte), toBitmap: () => h.bitmap, isEmpty: () => false,
    getSize: () => ({ width: 1920, height: 1080 })
  }
  self.resize = () => self
  return self
}
vi.mock('electron', () => ({
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ id: 1, size: { width: 1920, height: 1080 } }),
    getAllDisplays: () => [{}]
  },
  desktopCapturer: { getSources: async () => {
    h.grabs += 1; if (h.pauseDuringGrab) h.paused = true
    const during = h.duringGrab; h.duringGrab = null; during?.()
    if (h.failGrab) throw new Error('display asleep')
    return [{ thumbnail: image(), display_id: '1' }]
  } }
}))
vi.mock('../src/core/ingest', () => ({
  ingestEvent: (type: string, data: Record<string, unknown>, opts: Record<string, unknown>) => {
    if (h.paused && !opts.bypassPause) return null
    h.events.push({ type, data, opts }); return { id: `e${h.events.length}` }
  }
}))
vi.mock('../src/core/event-bus', () => ({ eventBus: { get paused() { return h.paused } } }))
vi.mock('../src/core/db/index', () => ({ getProjectDir: () => h.dir, dbGeneration: () => h.gen, dbReadOnly: () => h.readOnly }))
vi.mock('../src/core/capture-health', () => ({
  noteCaptureError: (_s: string, e: unknown) => { h.captureError = { at: Date.now(), message: e instanceof Error ? e.message : String(e) } },
  clearCaptureError: () => { h.captureError = undefined },
  getCaptureError: () => h.captureError,
  noteDbError: () => {}
}))
vi.mock('../src/main/services/capture-prerequisites', () => ({ currentScreenRecording: () => ({ id: 'screen-recording', state: h.access }) }))

const ID = { projectId: 'p', engagementId: 'e', operatorId: 'op' }
const ON = { enabled: true, intervalSec: 30, diffThreshold: 0 }

/** A bitmap whose dHash differs from `Buffer.alloc(288, 1)` in every bit
 *  (each pixel brighter than its right neighbour). */
const stripes = (): Buffer => {
  const b = Buffer.alloc(288)
  for (let p = 0; p < 72; p++) { const v = 255 - (p % 9) * 28; b[p * 4] = v; b[p * 4 + 1] = v; b[p * 4 + 2] = v; b[p * 4 + 3] = 255 }
  return b
}

async function agentWith(periodic?: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<import('../src/main/services/screenshot-agent').ScreenshotAgent> {
  const { ScreenshotAgent } = await import('../src/main/services/screenshot-agent')
  const agent = new ScreenshotAgent(undefined, undefined, () => h.free)
  agent.configure({ identity: ID, quality: 80, ...(periodic ? { periodic } : {}), ...extra } as never)
  current = agent as unknown as { periodicRunning: boolean }
  return agent
}

/** Advance the interval timer, then wait (in real time) for the capture it
 *  started: the write is real file I/O, which fake timers do not run. */
let current: { periodicRunning: boolean } | null = null
async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 200 && current?.periodicRunning; i++) await new Promise((r) => setTimeout(r, 5))
}

const periodicEvents = (): Array<{ data: Record<string, unknown>; opts: Record<string, unknown> }> =>
  h.events.filter((e) => e.data.trigger === 'periodic')

describe('periodic screenshots', () => {
  beforeEach(() => {
    // The interval only: the capture's own awaits and file writes run for real.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    h.events = []; h.readOnly = false; h.gen = 0; h.duringGrab = null; h.access = 'granted'; h.captureError = undefined; h.failGrab = false; h.free = null; h.paused = false; h.pauseDuringGrab = false; h.grabs = 0; h.bitmap = Buffer.alloc(288, 1); h.jpegByte = 7
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-periodic-'))
  })
  afterEach(() => { vi.useRealTimers(); fs.rmSync(h.dir, { recursive: true, force: true }) })

  it('an archived project takes no screenshot someone asks for: no grab, no file, no row (UI v2 §10.2)', async () => {
    h.readOnly = true
    const agent = await agentWith()
    expect(await agent.captureNow('manual')).toBeNull()
    expect(h.grabs).toBe(0)
    expect(h.events).toEqual([])
    expect(fs.existsSync(path.join(h.dir, 'screenshots')) ? fs.readdirSync(path.join(h.dir, 'screenshots')) : []).toEqual([])
    agent.stop()
  })

  it('are off by default: no switch, no timer', async () => {
    const agent = await agentWith()
    expect(vi.getTimerCount()).toBe(0)
    await tick(600_000)
    expect(h.events).toEqual([])
    agent.stop()
  })

  it('an old project file\'s intervalSec does not start them after an upgrade', async () => {
    // What config-apply hands over for a file written before 2026-11-18: the
    // old keys sit beside `quality`, and `periodic` is the default.
    const agent = await agentWith({ enabled: false, intervalSec: 60, diffThreshold: 5 }, { intervalSec: 30, diffThreshold: 12, captureOnCommand: true })
    expect(vi.getTimerCount()).toBe(0)
    await tick(600_000)
    expect(h.events).toEqual([])
    expect('onCommandEnd' in agent).toBe(false)
  })

  it('turned on, take one frame per interval, marked periodic and subject to pause', async () => {
    const agent = await agentWith(ON)
    expect(vi.getTimerCount()).toBe(1)
    await tick(29_000)
    expect(periodicEvents()).toHaveLength(0)
    h.jpegByte = 1; await tick(1_000)
    h.jpegByte = 2; await tick(30_000)
    const shots = periodicEvents()
    expect(shots).toHaveLength(2)
    // The pause gate in ingest applies: no bypass, unlike a capture someone asked for.
    expect(shots.every((e) => e.opts.bypassPause !== true)).toBe(true)
    agent.stop()
  })

  it('take nothing while recording is paused, and do not even grab the screen', async () => {
    const agent = await agentWith(ON)
    h.paused = true
    await tick(90_000)
    expect(h.events).toEqual([])
    expect(h.grabs).toBe(0)
    h.paused = false
    await tick(30_000)
    expect(periodicEvents()).toHaveLength(1)
    agent.stop()
  })

  // Security review of C1.5: a pause pressed while the screen is being
  // grabbed must not leave a file behind (ingest refuses the row, and a file
  // no row judges is what the bundle's file walk would otherwise pick up).
  it('write no file when recording is paused while the frame is being grabbed', async () => {
    const agent = await agentWith(ON)
    const writes = vi.spyOn(fs.promises, 'writeFile')
    h.pauseDuringGrab = true
    await tick(30_000)
    expect(writes).not.toHaveBeenCalled()
    writes.mockRestore()
    expect(h.grabs).toBe(1)
    expect(h.events).toEqual([])
    const shots = path.join(h.dir, 'screenshots')
    expect(fs.existsSync(shots) ? fs.readdirSync(shots) : []).toEqual([])
    agent.stop()
  })

  it('do not store a frame identical to the last one', async () => {
    const agent = await agentWith(ON)
    await tick(90_000)
    expect(periodicEvents()).toHaveLength(1)
    agent.stop()
  })

  it('with a difference threshold, skip a frame that changed less than it, and keep one that changed more', async () => {
    const agent = await agentWith({ enabled: true, intervalSec: 30, diffThreshold: 5 })
    await tick(30_000)
    // Other bytes, same picture to the eye: same dHash.
    h.jpegByte = 9
    await tick(30_000)
    expect(periodicEvents()).toHaveLength(1)
    // A new picture.
    h.jpegByte = 10; h.bitmap = stripes()
    await tick(30_000)
    expect(periodicEvents()).toHaveLength(2)
    agent.stop()
  })

  it('a manual capture of the same screen still lands, and is not deduped against periodic frames', async () => {
    const agent = await agentWith(ON)
    await tick(30_000)
    expect(await agent.captureNow('manual')).not.toBeNull()
    expect(await agent.captureNow('manual')).not.toBeNull()
    expect(h.events.map((e) => e.data.trigger)).toEqual(['periodic', 'manual', 'manual'])
    agent.stop()
  })

  it('turned off, or the project closed, stop the timer', async () => {
    const agent = await agentWith(ON)
    expect(vi.getTimerCount()).toBe(1)
    agent.configure({ periodic: { enabled: false, intervalSec: 30, diffThreshold: 0 } })
    expect(vi.getTimerCount()).toBe(0)
    agent.configure({ periodic: ON })
    expect(vi.getTimerCount()).toBe(1)
    agent.stop()
    expect(vi.getTimerCount()).toBe(0)
    await tick(120_000)
    expect(h.events).toEqual([])
  })

  it('an interval below the floor runs at the floor (10 s)', async () => {
    const agent = await agentWith({ enabled: true, intervalSec: 1, diffThreshold: 0 })
    await tick(9_000)
    expect(periodicEvents()).toHaveLength(0)
    await tick(1_000)
    expect(periodicEvents()).toHaveLength(1)
    agent.stop()
  })

  it('apply the screenshot store\'s size cap after each periodic frame, not after a manual one', async () => {
    const agent = await agentWith(ON)
    const after = vi.fn()
    agent.setAfterPeriodicCapture(after)
    await agent.captureNow('manual')
    expect(after).not.toHaveBeenCalled()
    await tick(30_000)
    expect(after).toHaveBeenCalledTimes(1)
    agent.stop()
  })
})

// C3.4 (UI v2 §13.3): the timer stops while the screen is locked or the
// machine asleep, never arms in a read-only project, and reports one state
// through capture health. Main side only.
describe('periodic screenshots: lock, sleep, read-only and status (C3.4)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    h.events = []; h.readOnly = false; h.gen = 0; h.duringGrab = null; h.access = 'granted'; h.captureError = undefined; h.failGrab = false; h.free = null
    h.paused = false; h.pauseDuringGrab = false; h.grabs = 0; h.bitmap = Buffer.alloc(288, 1); h.jpegByte = 7
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-periodic-'))
  })
  afterEach(() => { vi.useRealTimers(); fs.rmSync(h.dir, { recursive: true, force: true }) })

  it('stop while the screen is locked and start again on unlock', async () => {
    const agent = await agentWith(ON)
    agent.suspendPeriodic('lock')
    expect(vi.getTimerCount()).toBe(0)
    await tick(120_000)
    expect(h.grabs).toBe(0)
    expect(agent.periodicStatus()).toMatchObject({ state: 'suspended', reason: 'locked' })
    agent.resumePeriodic('lock')
    expect(vi.getTimerCount()).toBe(1)
    await tick(30_000)
    expect(periodicEvents()).toHaveLength(1)
    expect(agent.periodicStatus().state).toBe('running')
    agent.stop()
  })

  it('stay stopped until both the lock and the sleep have ended', async () => {
    const agent = await agentWith(ON)
    agent.suspendPeriodic('lock'); agent.suspendPeriodic('sleep')
    expect(agent.periodicStatus()).toMatchObject({ state: 'suspended', reason: 'asleep' })
    agent.resumePeriodic('sleep')
    expect(vi.getTimerCount()).toBe(0)
    expect(agent.periodicStatus()).toMatchObject({ state: 'suspended', reason: 'locked' })
    // An unlock that did not follow a lock changes nothing.
    agent.resumePeriodic('sleep')
    expect(vi.getTimerCount()).toBe(0)
    agent.resumePeriodic('lock')
    expect(vi.getTimerCount()).toBe(1)
    agent.stop()
  })

  it('a lock during the grab: the frame, perhaps the lock screen, is not stored', async () => {
    const agent = await agentWith(ON)
    h.duringGrab = () => agent.suspendPeriodic('lock')
    await tick(30_000)
    expect(h.grabs).toBe(1)
    expect(periodicEvents()).toEqual([])
    expect(fs.existsSync(path.join(h.dir, 'screenshots')) ? fs.readdirSync(path.join(h.dir, 'screenshots')) : []).toEqual([])
    agent.stop()
  })

  it('a lock does not hold a capture someone asks for', async () => {
    const agent = await agentWith(ON)
    agent.suspendPeriodic('lock')
    expect(await agent.captureNow('manual')).not.toBeNull()
    agent.stop()
  })

  it('a project switch during the grab: the frame lands in neither project', async () => {
    const agent = await agentWith(ON)
    h.duringGrab = () => { h.gen++ }
    await tick(30_000)
    expect(h.grabs).toBe(1)
    expect(h.events).toEqual([])
    expect(fs.existsSync(path.join(h.dir, 'screenshots')) ? fs.readdirSync(path.join(h.dir, 'screenshots')) : []).toEqual([])
    agent.stop()
  })

  it('never arm in a read-only project (archived or an imported bundle)', async () => {
    h.readOnly = true
    const agent = await agentWith(ON)
    expect(vi.getTimerCount()).toBe(0)
    expect(agent.periodicStatus()).toEqual({ state: 'unavailable', reason: 'read-only', skippedUnchanged: 0 })
    agent.resumePeriodic('lock')
    agent.configure({ periodic: { ...ON, intervalSec: 60 } })
    expect(vi.getTimerCount()).toBe(0)
    agent.stop()
  })

  it('report off, no permission, paused, error and the unchanged count', async () => {
    const off = await agentWith()
    expect(off.periodicStatus()).toEqual({ state: 'off', skippedUnchanged: 0 })
    off.stop()

    const agent = await agentWith({ ...ON, diffThreshold: 5 })
    h.access = 'missing'
    expect(agent.periodicStatus()).toMatchObject({ state: 'unavailable', reason: 'no-permission' })
    h.access = 'granted'
    h.paused = true
    expect(agent.periodicStatus().state).toBe('paused')
    h.paused = false

    await tick(30_000)
    await tick(30_000) // the same screen: left out
    const s = agent.periodicStatus()
    expect(s.state).toBe('running')
    expect(s.skippedUnchanged).toBe(1)
    expect(typeof s.lastFrameAt).toBe('number')

    h.failGrab = true
    await tick(30_000)
    expect(agent.periodicStatus()).toMatchObject({ state: 'error', lastError: { message: 'display asleep' } })
    h.failGrab = false; h.bitmap = stripes(); h.jpegByte = 9
    await tick(30_000)
    expect(agent.periodicStatus().state).toBe('running')

    agent.stop()
    expect(agent.periodicStatus()).toEqual({ state: 'unavailable', reason: 'no-project', skippedUnchanged: 0 })
  })

  // Review of #437, finding 1: after a project closes, a lock and unlock (or
  // a sleep and wake) re-armed the timer at the project picker.
  it.each(['lock', 'sleep'] as const)('after the project closes, a %s and its end arm no timer', async (why) => {
    const agent = await agentWith(ON)
    expect(vi.getTimerCount()).toBe(1)
    agent.stop()
    agent.suspendPeriodic(why)
    agent.resumePeriodic(why)
    expect(vi.getTimerCount()).toBe(0)
    await tick(120_000)
    expect(h.grabs).toBe(0)
  })

  it('close, lock, unlock, then an archived project opens: no timer', async () => {
    const agent = await agentWith(ON)
    agent.stop()
    agent.suspendPeriodic('lock')
    agent.resumePeriodic('lock')
    // An archived project opens read-only; its identity may be handed over.
    h.readOnly = true
    expect(vi.getTimerCount()).toBe(0)
    agent.configure({ identity: { ...ID }, periodic: ON } as never)
    expect(vi.getTimerCount()).toBe(0)
    agent.suspendPeriodic('lock'); agent.resumePeriodic('lock')
    expect(vi.getTimerCount()).toBe(0)
    await tick(120_000)
    expect(h.grabs).toBe(0)
  })

  it('a project opened again after a close arms the timer again', async () => {
    const agent = await agentWith(ON)
    agent.stop()
    agent.configure({ identity: { ...ID }, periodic: ON } as never)
    expect(vi.getTimerCount()).toBe(1)
    agent.stop()
  })

  // Review of #437, finding 2: the error state stuck on a static screen, and
  // another capture's failure during a tick was blamed on periodic capture.
  it('error clears on the next tick that works, an unchanged screen included', async () => {
    const agent = await agentWith({ ...ON, diffThreshold: 5 })
    await tick(30_000)
    expect(periodicEvents()).toHaveLength(1)
    h.failGrab = true
    await tick(30_000)
    expect(agent.periodicStatus().state).toBe('error')
    h.failGrab = false // the same screen as the stored frame
    await tick(30_000)
    expect(periodicEvents()).toHaveLength(1)
    expect(agent.periodicStatus()).toMatchObject({ state: 'running', skippedUnchanged: 1 })
    agent.stop()
  })

  it('a manual capture that fails is not a periodic error', async () => {
    const agent = await agentWith(ON)
    h.failGrab = true
    expect(await agent.captureNow('manual')).toBeNull()
    expect(h.captureError?.message).toBe('display asleep')
    expect(agent.periodicStatus().state).toBe('running')
    agent.stop()
  })

  // C3.4, lead decision: under 1 GB free the timer stops itself and capture
  // health says why. The owner may change the number.
  it('stop themselves with an error when less than 1 GB of disk is free', async () => {
    const agent = await agentWith(ON)
    h.free = 1024 * 1024 * 1024 - 1
    await tick(30_000)
    expect(h.grabs).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(agent.periodicStatus()).toMatchObject({ state: 'error', lastError: { message: 'Periodic screenshots stopped: less than 1 GB of disk space is free' } })
    expect(h.captureError?.message).toBe('Periodic screenshots stopped: less than 1 GB of disk space is free')
    // A capture someone asks for is not held by it.
    expect(await agent.captureNow('manual')).not.toBeNull()
    // Space freed and the setting saved again: the timer runs, and a frame clears the error.
    h.free = 1024 * 1024 * 1024
    agent.configure({ periodic: ON })
    expect(vi.getTimerCount()).toBe(1)
    h.jpegByte = 3
    await tick(30_000)
    expect(periodicEvents()).toHaveLength(1)
    expect(agent.periodicStatus().state).toBe('running')
    agent.stop()
  })

  it('an unreadable free-space probe holds nothing back', async () => {
    const agent = await agentWith(ON)
    h.free = null
    await tick(30_000)
    expect(periodicEvents()).toHaveLength(1)
    agent.stop()
  })
})

// Review of #437, finding 3: a launch while the screen is locked starts held,
// on the platforms where Electron reports the lock. The wiring main uses.
describe('watchPowerState', () => {
  const stub = (idle: string) => {
    const on = new Map<string, () => void>()
    return { on: (e: string, fn: () => void) => { on.set(e, fn) }, getSystemIdleState: vi.fn(() => idle), fire: (e: string) => on.get(e)?.(), events: () => [...on.keys()].sort() }
  }
  const agent = () => ({ suspendPeriodic: vi.fn(), resumePeriodic: vi.fn() })

  it.each(['darwin', 'win32'] as const)('on %s, a launch while locked starts held', async (platform) => {
    const { watchPowerState } = await import('../src/main/services/screenshot-agent')
    const a = agent(); const power = stub('locked')
    watchPowerState(a as never, power as never, platform)
    expect(a.suspendPeriodic).toHaveBeenCalledWith('lock')
    power.fire('unlock-screen')
    expect(a.resumePeriodic).toHaveBeenCalledWith('lock')
  })

  it('a launch while unlocked holds nothing; on Linux the lock is not read', async () => {
    const { watchPowerState } = await import('../src/main/services/screenshot-agent')
    const a = agent(); watchPowerState(a as never, stub('active') as never, 'darwin')
    expect(a.suspendPeriodic).not.toHaveBeenCalled()
    const l = agent(); const linux = stub('locked'); watchPowerState(l as never, linux as never, 'linux')
    expect(linux.getSystemIdleState).not.toHaveBeenCalled()
    expect(l.suspendPeriodic).not.toHaveBeenCalled()
  })

  it('listens to lock, unlock, sleep and wake, and maps each one', async () => {
    const { watchPowerState } = await import('../src/main/services/screenshot-agent')
    const a = agent(); const power = stub('active')
    watchPowerState(a as never, power as never, 'darwin')
    expect(power.events()).toEqual(['lock-screen', 'resume', 'suspend', 'unlock-screen'])
    power.fire('lock-screen'); power.fire('suspend'); power.fire('resume')
    expect(a.suspendPeriodic.mock.calls).toEqual([['lock'], ['sleep']])
    expect(a.resumePeriodic.mock.calls).toEqual([['sleep']])
  })

  it('an idle-state probe that throws holds nothing', async () => {
    const { watchPowerState } = await import('../src/main/services/screenshot-agent')
    const a = agent(); const power = { ...stub('locked'), getSystemIdleState: () => { throw new Error('no') } }
    expect(() => watchPowerState(a as never, power as never, 'win32')).not.toThrow()
    expect(a.suspendPeriodic).not.toHaveBeenCalled()
  })
})
