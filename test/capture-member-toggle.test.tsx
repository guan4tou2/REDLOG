// @vitest-environment jsdom
//
// The card's per-source switch writes config directly: one op, the source's
// own switch. It used to write the source's pack as well; there is no pack
// now (#138 S1), and a second op would be a write nobody asked for.

import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { render, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { CaptureHealthCard } from '../src/renderer/src/components/CaptureHealth'

function draw(sources: Record<string, unknown>[]): HTMLElement {
  const capture = { verdict: 'partial', recording: false, sources, lastEventAt: null, checkedAt: 1 }
  const { container } = render(
    <I18nProvider>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <CaptureHealthCard capture={capture as any} onNavigate={() => {}} onRefresh={() => {}} />
    </I18nProvider>
  )
  return container
}

describe('switching an optional source from the Capture Health card', () => {
  // The card sends only the switch it flips (config:patch), with the value it
  // read.
  let saved: Array<{ path: string[]; value?: unknown }> | null = null
  const bridge = (config: Record<string, unknown>): void => {
    ;(window as unknown as { redlog: unknown }).redlog = {
      config: {
        get: async () => config,
        patch: async (p: { ops: Array<{ path: string[]; value?: unknown }> }) => { saved = p.ops; return { ok: true, config: {}, revision: 'r' } }
      },
      hooks: { install: async () => ({ success: true, message: '' }), uninstall: async () => ({ success: true, message: '' }) }
    }
  }
  beforeEach(() => { saved = null })
  afterEach(() => cleanup())

  const fileWatcher = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'file-watcher',
    configPath: 'optionalCapture.fileWatcher',
    enabled: false,
    state: 'off',
    lastEventAt: null,
    ...over
  })

  it('turns on that source and nothing else', async () => {
    bridge({ optionalCapture: { fileWatcher: false, processMonitor: false, connectionMonitor: false } })
    const el = draw([fileWatcher()])
    fireEvent.click(within(el).getByText(/Other capture sources/))
    fireEvent.click(within(el).getByText('turn on'))
    await waitFor(() => expect(saved).not.toBeNull())
    expect(saved).toEqual([{ path: ['optionalCapture', 'fileWatcher'], value: true, base: false }])
  })

  it('turns on a source whose switch the file never had', async () => {
    bridge({})
    const el = draw([fileWatcher()])
    fireEvent.click(within(el).getByText(/Other capture sources/))
    fireEvent.click(within(el).getByText('turn on'))
    await waitFor(() => expect(saved).not.toBeNull())
    expect(saved).toEqual([{ path: ['optionalCapture', 'fileWatcher'], value: true, baseAbsent: true }])
  })

  it('turns off that source and leaves the others running', async () => {
    bridge({ optionalCapture: { fileWatcher: true, processMonitor: true } })
    const el = draw([fileWatcher({ enabled: true, state: 'ready', lastEventAt: 1 })])
    fireEvent.click(within(el).getByText(/Other capture sources/))
    fireEvent.click(within(el).getByText('turn off'))
    await waitFor(() => expect(saved).not.toBeNull())
    expect(saved).toEqual([{ path: ['optionalCapture', 'fileWatcher'], value: false, base: true }])
  })
})
