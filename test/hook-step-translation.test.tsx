// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen } from '@testing-library/react'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'
import { ManualStepList } from '../src/renderer/src/components/settings/ManualStepList'

// #97 item 4. The mitmproxy card's steps are built in core, in English, with
// no locale in reach. The interface is Chinese, so the zh-TW operator read the
// optional steps in English. A core step carries an `id`; the renderer looks up
// `settings.hookStep.<id>` and falls back to the label it was given, which is
// how a plugin's step (no id) keeps its author's words.

// Whether mitmdump is on this machine decides whether the install step exists,
// so both are driven rather than read off whichever machine runs the test.
let mitmdumpOnPath = true
vi.mock('../src/core/command-lookup', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/core/command-lookup')>()
  return { ...real, isOnPath: (cmd: string, opts?: Parameters<typeof real.isOnPath>[1]) =>
    /^mitm/.test(cmd) ? mitmdumpOnPath : real.isOnPath(cmd, opts) }
})

const tFor = (locale: Record<string, string>) =>
  (key: string, vars?: Record<string, string | number>): string =>
    (locale[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(vars?.[k] ?? `{{${k}}}`))

const stepsFor = async (onPath: boolean) => {
  mitmdumpOnPath = onPath
  vi.resetModules()
  const core = await import('../src/core/hooks-manager')
  const mitm = core.detectHooks().find((h) => h.id === 'mitmproxy')!
  return { setup: mitm.manualSteps!, teardown: core.buildRemovalSteps('mitmproxy', null)! }
}

describe('translated setup steps (#97 item 4)', () => {
  afterEach(() => cleanup())

  it('gives every mitmproxy step an id that both locales translate', async () => {
    for (const onPath of [true, false]) {
      const { setup, teardown } = await stepsFor(onPath)
      for (const step of [...setup, ...teardown]) {
        expect(step.id, step.label).toBeTruthy()
        const key = `settings.hookStep.${step.id}`
        // English is written twice, in core and in en.json: they must not drift.
        expect((en as Record<string, string>)[key], `en ${key}`).toBe(step.label)
        expect((zh as Record<string, string>)[key], `zh-TW ${key}`).toBeTruthy()
      }
    }
    // The install step only exists while mitmdump is missing.
    expect((await stepsFor(false)).setup.map((s) => s.id)).toContain('mitmproxy.install')
    expect((await stepsFor(true)).setup.map((s) => s.id)).not.toContain('mitmproxy.install')
  })

  it('shows the zh-TW line for a step with an id, and no English from core', async () => {
    const { setup, teardown } = await stepsFor(false)
    render(<ManualStepList steps={[...setup, ...teardown]} t={tFor(zh as Record<string, string>)} />)
    const text = document.body.textContent ?? ''
    expect(text).toContain((zh as Record<string, string>)['settings.hookStep.mitmproxy.dns'])
    expect(text).not.toContain('Optional')
    expect(text).not.toContain('Install it, then start HTTP capture again')
  })

  it('keeps the label it was given when a step has no id or no translation', () => {
    render(<ManualStepList
      steps={[{ label: 'Plugin author text' }, { id: 'acme.unknown', label: 'No translation yet' }]}
      t={tFor(zh as Record<string, string>)} />)
    expect(screen.getByText(/Plugin author text/)).toBeTruthy()
    expect(screen.getByText(/No translation yet/)).toBeTruthy()
  })
})
