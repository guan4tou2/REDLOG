// @vitest-environment jsdom
//
// t16j polish: while the walk runs, the line says how far it has got, as a
// number of events, and the result line comes back when it ends.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/components/Toast', async (orig) => ({
  ...(await orig<typeof import('../src/renderer/src/components/Toast')>()), toast: vi.fn()
}))
import { EvidenceHeader } from '../src/renderer/src/components/EvidenceHeader'
import { I18nProvider } from '../src/renderer/src/i18n'
import { _resetIssues } from '../src/renderer/src/lib/issues'
import { noteOpenProject, setLastVerifyResult } from '../src/renderer/src/lib/verifyResultCache'

let emit: (p: { walked: number; total: number }) => void = () => {}
let finish: (r: unknown) => void = () => {}

beforeEach(() => {
  window.localStorage.setItem('redlog-locale', 'en')
  noteOpenProject('p1')
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { count: vi.fn(async () => 0), onNewBatch: () => () => {} },
    project: { active: vi.fn(async () => ({ id: 'p1', name: 'demo' })) },
    chain: {
      anchors: vi.fn(async () => []), length: vi.fn(async () => 2500),
      verify: vi.fn(() => new Promise((resolve) => { finish = resolve })),
      onVerifyProgress: (cb: typeof emit) => { emit = cb; return () => { emit = () => {} } },
      anchorNow: vi.fn(), upgrade: vi.fn(async () => ({ upgraded: 0, scanned: 0 }))
    }
  }
})
afterEach(() => { cleanup(); _resetIssues(); setLastVerifyResult(null); noteOpenProject(null); vi.restoreAllMocks() })

it('counts the walk in events, then shows the verdict', async () => {
  render(<I18nProvider><EvidenceHeader page="screenshots" onNavigate={vi.fn()} /></I18nProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Verifying…' })).toBeTruthy())
  act(() => emit({ walked: 1000, total: 2500 }))
  const bar = await screen.findByTestId('evidence-verify-progress')
  expect(bar.textContent).toBe('1,000 of 2,500 events walked')
  expect(bar.getAttribute('role')).toBe('progressbar')
  expect(bar.getAttribute('aria-valuenow')).toBe('1000')
  expect(bar.getAttribute('aria-valuemax')).toBe('2500')
  // Rows chained during the walk do not make it say more than all of them.
  act(() => emit({ walked: 2600, total: 2500 }))
  expect(screen.getByTestId('evidence-verify-progress').textContent).toBe('2,500 of 2,500 events walked')
  await act(async () => { finish({ ok: true, walked: 2600, anchor: null, currentHead: 'h', authentication: 'none' }) })
  await waitFor(() => expect(screen.queryByTestId('evidence-verify-progress')).toBeNull())
  expect(screen.getByTestId('evidence-verify-result').textContent).toContain('2,600')
})
