import { describe, expect, it } from 'vitest'
import { CastTimeIndex } from '../src/main/cast-time-index'

// Where a pane's cast stood at a given moment (#94). Ingest brackets a
// command's output by these answers instead of by when its events arrived.

describe('CastTimeIndex', () => {
  it('answers the header size before anything was written', () => {
    const idx = new CastTimeIndex(1_000, 120)
    expect(idx.offsetAt(1_000, 'start')).toBe(120)
    expect(idx.offsetAt(5_000, 'end')).toBe(120)
  })

  it('cannot place a time before the recording began', () => {
    const idx = new CastTimeIndex(1_000, 120)
    expect(idx.offsetAt(999, 'start')).toBeNull()
    expect(idx.offsetAt(Number.NaN, 'end')).toBeNull()
  })

  it('places a command run between two prompts by its own times', () => {
    const idx = new CastTimeIndex(0, 100)
    idx.record(1_000, 100, 130)   // the typed command line, echoed
    idx.record(2_000, 130, 160)   // its output
    idx.record(2_400, 160, 180)   // the next prompt
    // A PowerShell command that started at 1.5 s and ended at 2.1 s, reported
    // after the prompt was drawn: its output is 130..160, not 0 bytes.
    expect(idx.offsetAt(1_500, 'start')).toBe(130)
    expect(idx.offsetAt(2_100, 'end')).toBe(160)
  })

  it('resolves a time inside a burst so that neither end of the output is cut', () => {
    const idx = new CastTimeIndex(0, 0, { coalesceMs: 10 })
    idx.record(1_000, 0, 10)
    idx.record(1_004, 10, 20)
    idx.record(1_008, 20, 30)
    // 1 002 falls inside the 1 000–1 008 window.
    expect(idx.offsetAt(1_002, 'start')).toBe(0)
    expect(idx.offsetAt(1_002, 'end')).toBe(30)
    // After the window, both read the same.
    expect(idx.offsetAt(1_009, 'start')).toBe(30)
    expect(idx.offsetAt(1_009, 'end')).toBe(30)
  })

  it('keeps a flood of output as a bounded number of windows', () => {
    const idx = new CastTimeIndex(0, 0, { coalesceMs: 10, maxWindows: 100 })
    let bytes = 0
    for (let t = 0; t < 100_000; t++) { idx.record(t, bytes, bytes + 1); bytes++ }
    // The oldest are gone and cannot be placed; the newest still can.
    expect(idx.offsetAt(0, 'start')).toBeNull()
    expect(idx.offsetAt(99_999, 'end')).toBe(100_000)
  })

  it('forgets what is older than it keeps', () => {
    const idx = new CastTimeIndex(0, 0, { keepMs: 60_000 })
    idx.record(1_000, 0, 10)
    idx.record(120_000, 10, 20)
    expect(idx.offsetAt(1_000, 'start')).toBeNull()
    expect(idx.offsetAt(120_000, 'end')).toBe(20)
  })

  it('answers the same after compacting what it dropped', () => {
    const idx = new CastTimeIndex(0, 0, { coalesceMs: 1, maxWindows: 1_000 })
    for (let t = 0; t < 5_000; t++) idx.record(t * 2, t, t + 1)
    expect(idx.offsetAt(9_998, 'end')).toBe(5_000)
    // The frame written at 9 000 itself counts as written by then.
    expect(idx.offsetAt(9_000, 'start')).toBe(4_501)
    expect(idx.offsetAt(7_000, 'start')).toBeNull()
  })
})
