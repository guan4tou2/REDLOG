// @vitest-environment jsdom
//
// A1: several out-of-scope targets in a short time ask, once and quietly,
// whether to switch project or pause. The app never does either by itself.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BURST_WINDOW_MS, INITIAL_BURST, SNOOZE_MS, observe, snooze } from '../src/renderer/src/lib/scopeBurst'

const counts = vi.hoisted(() => ({ value: { scopeObservations: 0, loading: false } }))
vi.mock('../src/renderer/src/lib/useAppCounts', () => ({ useAppCounts: () => counts.value }))
const toggle = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../src/renderer/src/lib/recordingToggle', () => ({ toggleRecordingWithFeedback: toggle }))
vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k}:${JSON.stringify(v)}` : k }) }))
import { ScopeBurstBar } from '../src/renderer/src/components/ScopeBurstBar'

afterEach(() => { cleanup(); counts.value = { scopeObservations: 0, loading: false }; toggle.mockClear() })

describe('observe', () => {
  it('takes the first count as a baseline, not a burst', () => {
    expect(observe(INITIAL_BURST, 40, 0).ask).toBe(false)
  })
  it('asks at three new observations inside the window, not when they are spread out', () => {
    let s = observe(INITIAL_BURST, 0, 0).state
    s = observe(s, 1, 1_000).state
    s = observe(s, 2, 2_000).state
    expect(observe(s, 3, 3_000).ask).toBe(true)
    let slow = observe(INITIAL_BURST, 0, 0).state
    for (let i = 1; i <= 3; i++) slow = observe(slow, i, i * BURST_WINDOW_MS).state
    expect(observe(slow, 3, 3 * BURST_WINDOW_MS).ask).toBe(false)
  })
  it('stays quiet while snoozed, and a recompute that lowers the count starts over', () => {
    const base = observe(INITIAL_BURST, 0, 0).state
    const quiet = snooze(base, 0)
    expect(observe(quiet, 5, 1_000).ask).toBe(false)
    expect(observe(quiet, 9, SNOOZE_MS + 1).ask).toBe(true)
    expect(observe(observe(base, 10, 1).state, 2, 2).ask).toBe(false)
  })
})

describe('ScopeBurstBar', () => {
  const draw = (recording: boolean | null, onSwitch = vi.fn()): ReturnType<typeof render> =>
    render(<ScopeBurstBar projectName="Acme" recording={recording} onSwitchProject={onSwitch} />)

  it('says nothing until a burst, then names the project and offers both ways out', () => {
    const onSwitch = vi.fn()
    const view = draw(true, onSwitch)
    expect(screen.queryByTestId('scope-burst-bar')).toBeNull()
    counts.value = { scopeObservations: 3, loading: false }
    view.rerender(<ScopeBurstBar projectName="Acme" recording={true} onSwitchProject={onSwitch} />)
    expect(screen.getByTestId('scope-burst-bar').textContent).toContain('scopeBurst.question:{"project":"Acme"}')
    fireEvent.click(screen.getByTestId('scope-burst-switch'))
    expect(onSwitch).toHaveBeenCalledOnce()
    expect(screen.queryByTestId('scope-burst-bar')).toBeNull()
  })

  it('pauses only when asked to, and a pause answers it', () => {
    const view = draw(true)
    counts.value = { scopeObservations: 4, loading: false }
    view.rerender(<ScopeBurstBar projectName="Acme" recording={true} onSwitchProject={vi.fn()} />)
    expect(toggle).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('scope-burst-pause'))
    expect(toggle).toHaveBeenCalledOnce()
    counts.value = { scopeObservations: 8, loading: false }
    act(() => { view.rerender(<ScopeBurstBar projectName="Acme" recording={false} onSwitchProject={vi.fn()} />) })
    expect(screen.queryByTestId('scope-burst-bar')).toBeNull()
  })
})

describe('the title bar (A1, UI v2 top bar)', () => {
  const bar = readFileSync(join(__dirname, '../src/renderer/src/components/shell/TopBar.tsx'), 'utf8')
  const status = readFileSync(join(__dirname, '../src/renderer/src/components/shell/RecordingStatus.tsx'), 'utf8')
  it('draws the project name as the strip\'s anchor', () => {
    const menu = readFileSync(join(__dirname, '../src/renderer/src/components/shell/ProjectMenu.tsx'), 'utf8')
    const at = menu.indexOf('data-testid="titlebar-leave-project"')
    const button = menu.slice(menu.lastIndexOf('<button', at), menu.indexOf('</button>', at))
    // Regular weight (UI v2: no bold outside headings), full text colour.
    expect(button).toContain('text-sm text-redlog-text')
    expect(button).not.toContain('font-semibold')
    expect(button).not.toContain('text-redlog-text-dim hover')
  })
  it('marks a pause with a 2px warn line and a resume beside the recording status', () => {
    expect(bar).toMatch(/recording === false && <span[^>]*data-testid="titlebar-paused-line"[^>]*h-0\.5 bg-redlog-warn/)
    expect(status).toContain('data-testid="titlebar-resume"')
  })
})
