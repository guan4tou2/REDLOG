// @vitest-environment jsdom
//
// C3.4 (UI v2 §13.3): the periodic screenshots group, as CaptureControlPage
// mounts it in Settings section 3. Six states from capture health, the 1 GB
// budget for unpicked frames, read-only shown but not run, and copy that says
// the frames are not masked and include RedLog's own window.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PeriodicScreenshotGroup, PERIODIC_DEFAULT } from '../src/renderer/src/components/settings/PeriodicScreenshotGroup'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'

const text = en as Record<string, string>
const t = (key: string, vars?: Record<string, string | number>): string => {
  let s = text[key] ?? key
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replace(`{{${k}}}`, String(v))
  return s
}
const ON = { enabled: true, intervalSec: 60, diffThreshold: 5 }
const GIB = 1024 * 1024 * 1024

afterEach(() => cleanup())

function line(): HTMLElement { return screen.getByRole('status') }

describe('periodic screenshots group', () => {
  it('defaults: off, 60 s, standard threshold, a 1 GB budget', () => {
    expect(PERIODIC_DEFAULT).toEqual({ enabled: false, intervalSec: 60, diffThreshold: 5, maxBytes: GIB })
    render(<PeriodicScreenshotGroup value={undefined} onChange={() => {}} readOnly={false} t={t} />)
    expect(line().textContent).toBe('Off.')
    expect(screen.queryByRole('group', { name: 'Space for unpicked periodic screenshots' })).toBeNull()
  })

  it.each([
    [{ state: 'off', skippedUnchanged: 0 }, 'off', 'Off.'],
    [{ state: 'running', skippedUnchanged: 3, lastFrameAt: 1 }, 'running', 'Running. 3 unchanged screens skipped.'],
    [{ state: 'paused', skippedUnchanged: 0 }, 'paused', 'Paused: recording is paused.'],
    [{ state: 'suspended', reason: 'locked', skippedUnchanged: 0 }, 'suspended', 'Stopped while the screen is locked.'],
    [{ state: 'suspended', reason: 'asleep', skippedUnchanged: 0 }, 'suspended', 'Stopped while the computer sleeps.'],
    [{ state: 'unavailable', reason: 'no-permission', skippedUnchanged: 0 }, 'unavailable', 'Not running: RedLog has no Screen Recording permission.'],
    [{ state: 'unavailable', reason: 'no-project', skippedUnchanged: 0 }, 'unavailable', 'Not running: no project is open.'],
    [{ state: 'error', skippedUnchanged: 0, lastError: { at: 1, message: "EACCES: open '/Users/x/p/screenshots/a.jpg'" } }, 'error', 'The last periodic screenshot failed. Capture Health says why.']
  ] as const)('state %j says one line', (status, state, said) => {
    render(<PeriodicScreenshotGroup value={ON} onChange={() => {}} status={status as never} readOnly={false} t={t} />)
    expect(line().getAttribute('data-periodic-state')).toBe(state)
    expect(line().textContent).toBe(said)
    // The failure's own text, which can hold a path, is not shown here.
    expect(document.body.textContent).not.toContain('/Users/')
  })

  it('turned on, says the frames are not exported and not masked, and include RedLog', () => {
    render(<PeriodicScreenshotGroup value={ON} onChange={() => {}} readOnly={false} t={t} />)
    expect(screen.getByText(text['settings.screenshot.periodic.notExported'])).toBeTruthy()
    expect(screen.getByText("Periodic screenshots are not masked, and they include RedLog's own window.")).toBeTruthy()
  })

  it('the budget writes maxBytes in the same block; 1 GB is pressed by default', () => {
    const onChange = vi.fn()
    render(<PeriodicScreenshotGroup value={ON} onChange={onChange} readOnly={false} t={t} />)
    expect(screen.getByRole('button', { name: '1 GB' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '5 GB' }))
    expect(onChange).toHaveBeenLastCalledWith({ ...ON, maxBytes: 5 * GIB })
    fireEvent.click(screen.getByRole('button', { name: 'No limit' }))
    expect(onChange).toHaveBeenLastCalledWith({ ...ON, maxBytes: 0 })
    fireEvent.click(screen.getByRole('button', { name: 'Every 5 minutes' }))
    // Picking the interval writes no budget the operator did not pick.
    expect(onChange).toHaveBeenLastCalledWith({ ...ON, intervalSec: 300 })
  })

  it('read-only: shown, every control disabled, and the line says why', () => {
    const onChange = vi.fn()
    render(<PeriodicScreenshotGroup value={ON} onChange={onChange} status={{ state: 'running', skippedUnchanged: 0 }} readOnly t={t} />)
    expect(line().textContent).toBe('Not running: this project is read-only.')
    for (const b of screen.getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '5 GB' }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('has every string in both languages', () => {
    const keys = Object.keys(en).filter((k) => k.startsWith('settings.screenshot.periodic.'))
    expect(keys.length).toBeGreaterThan(20)
    for (const k of keys) expect((zh as Record<string, string>)[k], k).toBeTruthy()
  })
})
