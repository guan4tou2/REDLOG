// @vitest-environment jsdom
//
// What the HUD frame says about its state, in a form a test can read: every
// control is a real, named <button>; the frame marks an exposed address and
// click-through on itself; and the recording and IP states are words, with the
// coloured ticks beside them hidden from assistive tech (colour is never the
// only carrier — UIUX-STANDARD §1, §8).

import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import OverlayApp from '../src/renderer/src/OverlayApp'

const unsub = (): void => {}

function install(o: { safety?: 'safe' | 'exposed' | 'unknown'; recording?: boolean; prefs?: Record<string, unknown> } = {}): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    overlay: {
      autosize: vi.fn(), hide: vi.fn(), mouseEnter: vi.fn(), mouseLeave: vi.fn(), setPassThrough: vi.fn(),
      releaseFocus: vi.fn(), addMarker: vi.fn(), quickMark: vi.fn(), onInteractive: vi.fn(() => unsub)
    },
    config: { getPrefs: async () => ({ showMarkButton: true, ...o.prefs }) },
    ip: { getStatus: async () => ({ externalIP: '203.0.113.7', internalIP: '10.8.0.3', ipSafety: o.safety ?? 'safe', lastCheck: Date.now(), error: null }), onStatus: () => unsub },
    recording: { get: async () => o.recording ?? true, onChange: () => unsub },
    pivots: { getActive: async () => [], onChange: () => unsub }
  }
}
async function mount(): Promise<void> {
  render(<I18nProvider><OverlayApp /></I18nProvider>)
  await act(async () => {})
}
const frame = (): HTMLElement => screen.getByTestId('hud-frame')
const corners = (): HTMLElement[] => screen.getAllByTestId('hud-corner')
const tick = (id: string): HTMLElement => screen.getByTestId(id).previousElementSibling as HTMLElement

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en') })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.localStorage.clear()
})

function mockMotion(matches: boolean): (reduce: boolean) => void {
  const query = Object.assign(new EventTarget(), { matches })
  vi.stubGlobal('matchMedia', vi.fn(() => query))
  return (reduce) => {
    query.matches = reduce
    query.dispatchEvent(new Event('change'))
  }
}

it('makes expand, hide and every action a focusable button with a name', async () => {
  install(); await mount()
  for (const name of ['Show details', /Hide HUD/]) {
    const b = screen.getByRole('button', { name })
    expect(b.tagName).toBe('BUTTON')
    expect(b.tabIndex).toBe(0)
  }
  fireEvent.click(screen.getByRole('button', { name: 'Show details' }))
  for (const name of ['Hide details', /Add marker/, 'Click-through', /Keep expanded/]) {
    const b = screen.getByRole('button', { name })
    expect(b.tagName).toBe('BUTTON')
    expect(b.tabIndex).toBe(0)
  }
})

it('names the two states in words; the ticks beside them are hidden', async () => {
  install({ safety: 'safe' }); await mount()
  const rec = screen.getByTestId('hud-rec')
  const ip = screen.getByTestId('hud-ip-state')
  expect(rec.textContent).toBe('REC')
  expect(ip.textContent).toBe('SAFE')
  for (const word of [rec, ip]) {
    const tick = word.previousElementSibling as HTMLElement
    expect(tick.textContent).toBe('')
    expect(tick.getAttribute('aria-hidden')).toBe('true')
  }
})

it('marks the frame as exposed, opens the details and keeps the collapse control inert', async () => {
  install({ safety: 'exposed' }); await mount()
  expect(frame().getAttribute('data-state')).toBe('exposed')
  expect(screen.getByTestId('hud-ip-state').textContent).toBe('EXPOSED')
  // the corner marks take the danger colour (#ff4d4f)
  for (const c of corners()) expect(c.style.borderColor).toBe('rgb(255, 77, 79)')
  const collapse = screen.getByRole('button', { name: 'Hide details' })
  expect(collapse.getAttribute('aria-disabled')).toBe('true')
  expect(collapse.getAttribute('title')).toBe('Details stay open while the external IP is exposed')
  fireEvent.click(collapse)
  expect(screen.getByRole('button', { name: 'Hide details' })).toBeTruthy()
  expect(screen.getByTestId('hud-add-marker')).toBeTruthy()
})

it('does not mark a safe frame as exposed, and its collapse control works', async () => {
  install({ safety: 'safe' }); await mount()
  expect(frame().getAttribute('data-state')).toBe('safe')
  for (const c of corners()) expect(c.style.borderColor).toBe('rgb(63, 199, 214)')
  fireEvent.click(screen.getByRole('button', { name: 'Show details' }))
  const collapse = screen.getByRole('button', { name: 'Hide details' })
  expect(collapse.getAttribute('aria-disabled')).toBeNull()
  fireEvent.click(collapse)
  expect(screen.queryByTestId('hud-add-marker')).toBeNull()
})

it('marks click-through on the frame with dashed corners, and leaves the external IP undimmed', async () => {
  install({ prefs: { passThrough: true, passThroughOpacity: 0.4 } }); await mount()
  expect(frame().getAttribute('data-pass-through')).toBe('true')
  expect(corners()).toHaveLength(4)
  for (const c of corners()) expect(c.style.borderStyle).toBe('dashed')
  // Opacity on any element between a node and the frame dims that node.
  const dimmedBelowFrame = (el: HTMLElement): boolean => {
    for (let n: HTMLElement | null = el; n && n !== frame(); n = n.parentElement) {
      if (n.style.opacity && Number(n.style.opacity) < 1) return true
    }
    return false
  }
  expect(dimmedBelowFrame(screen.getByTestId('hud-rec'))).toBe(true)
  expect(dimmedBelowFrame(screen.getAllByText('203.0.113.7')[0])).toBe(false)
})

it('draws solid corners when click-through is off', async () => {
  install(); await mount()
  expect(frame().getAttribute('data-pass-through')).toBeNull()
  for (const c of corners()) expect(c.style.borderStyle).toBe('solid')
})

// #37: one clock for everything that blinks. With a timer apiece an exposed
// HUD drew about three times the frames of a recording one; on one clock the
// two bars and the alarm change in the same task, which is one frame.
it('steps the recording bar, the exposed bar and the alarm together, on one clock', async () => {
  vi.useFakeTimers()
  const setInterval = vi.spyOn(window, 'setInterval')
  install({ safety: 'exposed' }); await mount()
  expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([1000, 550]) // HUD freshness, the blink clock
  const rec = tick('hud-rec')
  const ip = tick('hud-ip-state')
  const now = (): string[] => [rec.style.opacity, ip.style.opacity, String(frame().getAttribute('data-alarm'))]
  expect(now()).toEqual(['1', '1', 'rest'])
  vi.advanceTimersByTime(549)
  expect(now()).toEqual(['1', '1', 'rest'])
  vi.advanceTimersByTime(1)
  expect(now()).toEqual(['0.15', '0.35', 'peak'])
  act(() => vi.advanceTimersByTime(550))
  expect(now()).toEqual(['1', '1', 'dim'])
  vi.advanceTimersByTime(550)
  expect(now()).toEqual(['0.15', '0.35', 'peak'])
  for (const el of [rec, ip]) {
    expect(el.style.animation).toBe('')
    expect(el.style.transition).toBe('')
    // A layer of its own while it blinks, so a step repaints nothing.
    expect(el.style.willChange).toBe('opacity')
  }
})

it('keeps ticks solid under reduced motion and follows preference changes', async () => {
  vi.useFakeTimers()
  const setInterval = vi.spyOn(window, 'setInterval')
  const clearInterval = vi.spyOn(window, 'clearInterval')
  const setReducedMotion = mockMotion(true)
  install({ safety: 'exposed' }); await mount()
  expect(window.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
  expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([1000]) // HUD freshness
  const rec = tick('hud-rec')
  const ip = tick('hud-ip-state')
  vi.advanceTimersByTime(700)
  expect([rec.style.opacity, ip.style.opacity]).toEqual(['1', '1'])

  setReducedMotion(false)
  expect(setInterval.mock.calls.slice(1).map(([, ms]) => ms)).toEqual([550])
  act(() => vi.advanceTimersByTime(550))
  expect([rec.style.opacity, ip.style.opacity]).toEqual(['0.15', '0.35'])
  setReducedMotion(true)
  for (const { value } of setInterval.mock.results.slice(1)) {
    expect(clearInterval).toHaveBeenCalledWith(value)
  }
  expect([rec.style.opacity, ip.style.opacity]).toEqual(['1', '1'])
})

it('does not schedule an interval for paused recording or a safe IP', async () => {
  vi.useFakeTimers()
  const setInterval = vi.spyOn(window, 'setInterval')
  install({ recording: false }); await mount()
  expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([1000])
  expect([tick('hud-rec').style.opacity, tick('hud-ip-state').style.opacity]).toEqual(['1', '1'])
  // A bar that is not blinking keeps no layer.
  expect([tick('hud-rec').style.willChange, tick('hud-ip-state').style.willChange]).toEqual(['', ''])
})

it('pauses the tick intervals while hidden, restarts them on show and clears them on unmount', async () => {
  vi.useFakeTimers()
  const setInterval = vi.spyOn(window, 'setInterval')
  const clearInterval = vi.spyOn(window, 'clearInterval')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  install({ safety: 'exposed' }); await mount()
  expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([])

  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([1000, 550])
  vi.advanceTimersByTime(550)
  expect(tick('hud-rec').style.opacity).toBe('0.15')

  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  for (const { value } of setInterval.mock.results) {
    expect(clearInterval).toHaveBeenCalledWith(value)
  }
  expect(tick('hud-rec').style.opacity).toBe('1')

  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(setInterval.mock.calls.slice(2).map(([, ms]) => ms)).toEqual([1000, 550])
  cleanup()
  for (const { value } of setInterval.mock.results.slice(2)) {
    expect(clearInterval).toHaveBeenCalledWith(value)
  }
  document.dispatchEvent(new Event('visibilitychange'))
  expect(setInterval).toHaveBeenCalledTimes(4)
})

it('keeps every infinite animation out of the overlay source', () => {
  const source = readFileSync('src/renderer/src/OverlayApp.tsx', 'utf8')
  const ticks = source.match(/<[^\n]+(?=\n\s*<span data-testid="hud-(?:rec|ip-state)")/g) ?? []
  expect(ticks).toHaveLength(2)
  expect(source).not.toMatch(/@keyframes/)
  expect(source).not.toMatch(/\binfinite\b/)
  expect(source).not.toMatch(/animation:/)
  const component = source.slice(source.indexOf('function HudTick('), source.indexOf('export default function OverlayApp('))
  expect(component).toContain('return <span')
})

// The overlay loads no app stylesheet, so the alarm's rules live in its own
// inline <style>, keyed on the frame's data-alarm attribute.
const css = (): string => Array.from(document.querySelectorAll('style')).map((st) => st.textContent).join('\n')
const alarmOf = (): string | null => frame().getAttribute('data-alarm')
const tint = (): HTMLElement | null => screen.queryByTestId('hud-alarm-tint')
const dimCorners = (): HTMLElement[] => screen.queryAllByTestId('hud-corner-dim')

// Exposed with the flash pref on (the default): the panel itself steps to a
// red tint with the frame and corner marks, not only a 1px border. The clock
// flips one attribute. The peak is drawn once, on a layer of its own, and the
// rules change opacity only: a rule that changed a colour would have the whole
// panel, text included, drawn again on every step (#37).
it('draws the peak once on its own layer, and steps it by opacity alone', async () => {
  install({ safety: 'exposed' }); await mount()
  const layer = tint()!
  expect(layer.parentElement).toBe(frame())
  expect(layer.classList.contains('hudAlarmTint')).toBe(true)
  expect(layer.style.background).toBe('rgb(84, 29, 30)')       // HUD.alarm
  expect(layer.style.border).toBe('1px solid rgb(255, 77, 79)') // HUD.danger, over the frame's own border
  expect(layer.style.inset).toBe('-1px')
  expect(layer.style.zIndex).toBe('-1')                         // over the frame's background, under its content
  expect(frame().style.isolation).toBe('isolate')
  expect(layer.style.willChange).toBe('opacity')
  expect(layer.style.pointerEvents).toBe('none')
  expect(layer.getAttribute('aria-hidden')).toBe('true')

  const rules = css()
  expect(rules).toMatch(/\.hudAlarmTint\s*\{\s*opacity:\s*0;\s*\}/)
  expect(rules).toMatch(/\[data-alarm="peak"\]\s*>\s*\.hudAlarmTint\s*\{\s*opacity:\s*1;\s*\}/)
  expect(rules).toMatch(/\[data-alarm="dim"\]\s*>\s*\.hudMark\s*\{\s*opacity:\s*0;\s*\}/)
  // No rule is written for "rest": with the clock off the tint stays hidden
  // and the marks stay shown, which is the steady exposed panel.
  expect(rules).not.toMatch(/\[data-alarm="rest"\]/)
  // And none of them names a colour.
  for (const [, body] of rules.matchAll(/\[data-alarm[^{]*\{([^}]*)\}/g)) expect(body).not.toMatch(/color|background/)
  expect(frame().style.animation).toBe('')
  for (const c of corners()) expect(c.style.animation).toBe('')
})

it('flashes the corner marks by hiding them over the same marks in the exposed frame\'s colour', async () => {
  install({ safety: 'exposed' }); await mount()
  const marks = corners(), under = dimCorners()
  expect(under).toHaveLength(4)
  marks.forEach((mark, i) => {
    expect(mark.classList.contains('hudMark')).toBe(true)
    expect(mark.style.borderColor).toBe('rgb(255, 77, 79)')     // the danger colour: the peak, and the steady panel
    expect(mark.style.willChange).toBe('opacity')
    const dim = under[i]
    expect(dim.classList.contains('hudMark')).toBe(false)        // the dim rule must not hide it
    expect(dim.style.borderColor).toBe('rgb(90, 34, 36)')       // HUD.borderExposed
    for (const side of ['left', 'right', 'top', 'bottom', 'width', 'height', 'borderWidth', 'borderStyle'] as const) expect(dim.style[side]).toBe(mark.style[side])
    // Under the mark it stands in for.
    expect(dim.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(dim.getAttribute('aria-hidden')).toBe('true')
  })
})

it('draws no alarm layer for a safe address', async () => {
  install({ safety: 'safe' }); await mount()
  expect(tint()).toBeNull()
  expect(dimCorners()).toHaveLength(0)
  for (const c of corners()) expect(c.style.willChange).toBe('')
})

it('steps the alarm between peak and dim every 550 ms without a React render', async () => {
  vi.useFakeTimers()
  const setInterval = vi.spyOn(window, 'setInterval')
  install({ safety: 'exposed' }); await mount()
  expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([1000, 550])
  const el = frame()
  expect(alarmOf()).toBe('rest')
  vi.advanceTimersByTime(549)
  expect(alarmOf()).toBe('rest')
  vi.advanceTimersByTime(1)
  expect(alarmOf()).toBe('peak')
  vi.advanceTimersByTime(550)
  expect(alarmOf()).toBe('dim')
  vi.advanceTimersByTime(550)
  expect(alarmOf()).toBe('peak')
  expect(frame()).toBe(el)
})

it('keeps the alarm at rest under reduced motion and follows preference changes', async () => {
  vi.useFakeTimers()
  const setReducedMotion = mockMotion(true)
  install({ safety: 'exposed' }); await mount()
  expect(frame().style.background).not.toBe('')
  vi.advanceTimersByTime(2000)
  expect(alarmOf()).toBe('rest')
  setReducedMotion(false)
  vi.advanceTimersByTime(550)
  expect(alarmOf()).toBe('peak')
  setReducedMotion(true)
  expect(alarmOf()).toBe('rest')
  vi.advanceTimersByTime(2000)
  expect(alarmOf()).toBe('rest')
})

it('stops the alarm timer while hidden and on unmount', async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  install({ safety: 'exposed' }); await mount()
  vi.advanceTimersByTime(2000)
  const base = vi.getTimerCount() // one-shot timers have fired by now
  expect(alarmOf()).toBe('rest')

  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(vi.getTimerCount()).toBe(base + 2) // HUD freshness and the blink clock
  vi.advanceTimersByTime(550)
  expect(alarmOf()).toBe('peak')

  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(alarmOf()).toBe('rest')
  expect(vi.getTimerCount()).toBe(base)

  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(vi.getTimerCount()).toBe(base + 2)
  cleanup()
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves no alarm timer when the flash pref is off', async () => {
  vi.useFakeTimers()
  const setInterval = vi.spyOn(window, 'setInterval')
  install({ safety: 'exposed', prefs: { flashOnExposed: false } }); await mount()
  expect(alarmOf()).toBeNull()
  expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([1000, 550]) // freshness, and the clock the two bars still blink on
  vi.advanceTimersByTime(2000)
  expect(alarmOf()).toBeNull()
  expect(frame().style.animation).toBe('')
  for (const c of corners()) expect(c.style.animation).toBe('')
  // Nor the alarm's layers: the exposed panel is drawn steady.
  expect(tint()).toBeNull()
  expect(dimCorners()).toHaveLength(0)
  for (const c of corners()) expect(c.style.willChange).toBe('')
})

it('stops the clock once nothing on the HUD blinks', async () => {
  vi.useFakeTimers()
  const setInterval = vi.spyOn(window, 'setInterval')
  const clearInterval = vi.spyOn(window, 'clearInterval')
  let push: ((s: unknown) => void) | undefined
  install({ recording: false, safety: 'exposed' })
  const w = window as unknown as { redlog: { ip: { onStatus: (cb: (s: unknown) => void) => () => void } } }
  w.redlog.ip.onStatus = (cb) => { push = cb; return unsub }
  await mount()
  const clock = setInterval.mock.results[setInterval.mock.calls.findIndex(([, ms]) => ms === 550)]?.value
  expect(clock).toBeDefined()
  expect(clearInterval).not.toHaveBeenCalledWith(clock)
  await act(async () => { push!({ externalIP: '198.51.100.1', internalIP: '10.8.0.3', ipSafety: 'safe', lastCheck: Date.now(), error: null }) })
  expect(alarmOf()).toBeNull()
  expect(clearInterval).toHaveBeenCalledWith(clock)
  // And no other is started in its place.
  expect(setInterval.mock.calls.filter(([, ms]) => ms === 550)).toHaveLength(1)
})

it('returns to rest when the address stops being exposed, while the recording bar blinks on', async () => {
  vi.useFakeTimers()
  let push: ((s: unknown) => void) | undefined
  install({ safety: 'exposed' })
  const w = window as unknown as { redlog: { ip: { onStatus: (cb: (s: unknown) => void) => () => void } } }
  w.redlog.ip.onStatus = (cb) => { push = cb; return unsub }
  await mount()
  const before = vi.getTimerCount()
  vi.advanceTimersByTime(550)
  expect(alarmOf()).toBe('peak')
  await act(async () => { push!({ externalIP: '198.51.100.1', internalIP: '10.8.0.3', ipSafety: 'safe', lastCheck: Date.now(), error: null }) })
  expect(alarmOf()).toBeNull()
  // The alarm's layers go with it.
  expect(tint()).toBeNull()
  expect(dimCorners()).toHaveLength(0)
  // The clock runs on for the recording bar, which is still blinking; the
  // exposed bar is solid again.
  expect(vi.getTimerCount()).toBe(before)
  expect(tick('hud-ip-state').style.opacity).toBe('1')
  vi.advanceTimersByTime(550)
  expect(tick('hud-rec').style.opacity).toBe('1')
  vi.advanceTimersByTime(550)
  expect([tick('hud-rec').style.opacity, tick('hud-ip-state').style.opacity]).toEqual(['0.15', '1'])
})
