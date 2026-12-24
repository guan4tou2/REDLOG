import { describe, expect, it } from 'vitest'
import { createPublishPacer, type PacerClock } from '../src/renderer/src/lib/timelinePacer'

// #19: paged history asks the pacer with a floor between publishes, so a
// cheap publish no longer makes pages publish more often. The floor may only
// delay a publish; what a publish sends is whatever is stored when it runs.

function fakeClock(): PacerClock & { t: number; advance: (ms: number) => void } {
  const timers: { at: number; cb: () => void }[] = []
  const frames: (() => void)[] = []
  const clock = {
    t: 0,
    now: () => clock.t,
    frame: (cb: () => void) => { frames.push(cb); return cb },
    cancelFrame: (h: unknown) => { const i = frames.indexOf(h as () => void); if (i >= 0) frames.splice(i, 1) },
    timeout: (cb: () => void, ms: number) => { const x = { at: clock.t + ms, cb }; timers.push(x); return x },
    cancelTimeout: (h: unknown) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1) },
    // One millisecond at a time; a frame runs at the end of each.
    advance(ms: number) {
      for (let k = 0; k < ms; k++) {
        clock.t++
        for (const x of timers.filter((x) => x.at <= clock.t)) { timers.splice(timers.indexOf(x), 1); x.cb() }
        for (const f of frames.splice(0)) f()
      }
    }
  }
  return clock
}

describe('the pacer with a floor between publishes', () => {
  it('publishes at most once per floor, and the last publish sends every stored row', () => {
    const clock = fakeClock()
    const stored: number[] = []
    const sent: number[][] = []
    // A cheap publish: without a floor it would run every frame.
    const pacer = createPublishPacer(() => { sent.push([...stored]); clock.t += 2 }, { clock })
    for (let i = 0; i < 100; i++) { stored.push(i); pacer.request(500); clock.advance(20) }
    clock.advance(1000)
    const starts = sent.length
    expect(starts).toBeLessThanOrEqual(Math.ceil((100 * 20 + 1000) / 500) + 1)
    expect(sent[sent.length - 1]).toEqual(stored)
  })
  it('without a floor, a cheap publish still runs on the next frame', () => {
    const clock = fakeClock()
    let n = 0
    const pacer = createPublishPacer(() => { n++; clock.t += 2 }, { clock })
    for (let i = 0; i < 10; i++) { pacer.request(); clock.advance(20) }
    expect(n).toBe(10)
  })
  it('a floor never delays the first publish', () => {
    const clock = fakeClock()
    let n = 0
    const pacer = createPublishPacer(() => { n++ }, { clock })
    pacer.request(500)
    clock.advance(1)
    expect(n).toBe(1)
  })
})
