// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import CaptureControlPage from '../src/renderer/src/components/settings/CaptureControlPage'
import type { ConfigState } from '../src/renderer/src/components/settings/SettingsShared'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'

// Owner ruling 2026-12-25 §3: periodic screenshots come back on the capture
// page, off by default, with an interval and a difference threshold. The
// switch is `screenshot.periodic.enabled`; an old project file's top-level
// `intervalSec` does not turn it on. The page says these frames stay out of
// exports unless picked one by one.

const text = en as Record<string, string>
const t = (key: string, vars?: Record<string, string | number>): string => {
  let s = text[key] ?? key
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replace(`{{${k}}}`, String(v))
  return s
}

beforeEach(() => {
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform: 'darwin',
    plugins: { list: vi.fn(async () => []), officialAgents: vi.fn(async () => []) },
    agents: { sources: vi.fn(async () => []) },
    hooks: { detect: vi.fn(async () => []) },
    capture: { health: vi.fn(async () => ({ verdict: 'healthy', sources: [] })) }
  }
})
afterEach(() => cleanup())

let last: ConfigState | null = null
function Capture({ screenshot }: { screenshot: Record<string, unknown> }): JSX.Element {
  const [config, setConfig] = useState({ engagement: { id: 'p' }, optionalCapture: {}, screenshot } as unknown as ConfigState)
  return <CaptureControlPage config={config} setConfig={(c) => { last = c; setConfig(c) }} t={t} />
}

const row = async (container: HTMLElement): Promise<HTMLElement> =>
  waitFor(() => container.querySelector('[data-source-id="screenshot"]') as HTMLElement)

describe('periodic screenshots on the capture page', () => {
  beforeEach(() => { last = null })

  it('are off for an old project file that still carries intervalSec, and show no interval until turned on', async () => {
    const { container } = render(<Capture screenshot={{ quality: 70, intervalSec: 30, diffThreshold: 12, captureOnCommand: true }} />)
    const page = await row(container)
    const toggle = screen.getByLabelText(text['settings.screenshot.periodic.enable']) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(page.querySelectorAll('button[aria-pressed]')).toHaveLength(0)
    expect(last).toBeNull()
  })

  it('turned on, write the new block with its defaults, and say the frames stay out of exports', async () => {
    const { container } = render(<Capture screenshot={{ quality: 85 }} />)
    const page = await row(container)
    fireEvent.click(screen.getByLabelText(text['settings.screenshot.periodic.enable']))
    expect((last as unknown as { screenshot: unknown }).screenshot).toEqual({
      quality: 85, periodic: { enabled: true, intervalSec: 60, diffThreshold: 5 }
    })
    expect(page.textContent).toContain(text['settings.screenshot.periodic.notExported'])
    const pressed = [...page.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent)
    // C3.4: and the unpicked frames' 1 GB budget, shown though not written.
    expect(pressed).toEqual([text['settings.screenshot.periodic.interval.60s'], text['settings.screenshot.periodic.diff.standard'], text['settings.screenshot.periodic.budget.1gb']])
  })

  it('change the interval and the threshold in the same block', async () => {
    const { container } = render(<Capture screenshot={{ quality: 85, periodic: { enabled: true, intervalSec: 60, diffThreshold: 5 } }} />)
    await row(container)
    fireEvent.click(screen.getByRole('button', { name: text['settings.screenshot.periodic.interval.5m'] }))
    expect((last as unknown as { screenshot: { periodic: unknown } }).screenshot.periodic).toEqual({ enabled: true, intervalSec: 300, diffThreshold: 5 })
    fireEvent.click(screen.getByRole('button', { name: text['settings.screenshot.periodic.diff.off'] }))
    expect((last as unknown as { screenshot: { periodic: unknown } }).screenshot.periodic).toEqual({ enabled: true, intervalSec: 300, diffThreshold: 0 })
    fireEvent.click(screen.getByLabelText(text['settings.screenshot.periodic.enable']))
    expect((last as unknown as { screenshot: { periodic: { enabled: boolean } } }).screenshot.periodic.enabled).toBe(false)
  })

  it('have every string in both languages, and none says "screenshot on command end"', () => {
    const keys = Object.keys(en).filter((k) => k.startsWith('settings.screenshot.periodic.'))
    expect(keys.length).toBeGreaterThanOrEqual(9)
    for (const k of keys) expect((zh as Record<string, string>)[k], k).toBeTruthy()
    expect(Object.keys(en).some((k) => /onCommand/.test(k))).toBe(false)
  })
})
