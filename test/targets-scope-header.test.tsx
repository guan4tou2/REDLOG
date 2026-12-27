// @vitest-environment jsdom
//
// Spec 069 T019: the rule state above Targets and the observations count.
// A failed read of the rules is its own state — never "not set". UI v2 PR 3a:
// the heading and the targets|scope tabs became the Targets view's rules strip
// and its two fixed rows.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderTargetsView } from './helpers/renderTargetsView'

type Cfg = { scope?: { targets?: string[]; excludeTargets?: string[] } }
function install(config: () => Promise<Cfg>, observations = 2, targets = 5): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    config: { get: vi.fn(config) },
    events: {
      aggregateTargets: async () => Array.from({ length: targets }, (_, i) => ({ target: `t${i}`, eventCount: 1, firstSeen: 0, lastSeen: 0 })),
      getCount: async () => 0, onNewBatch: () => () => {}
    },
    chain: { length: async () => 0 },
    loot: { getCount: async () => 0 },
    scope: { getObservationCount: async () => observations, isConfigured: async () => true },
    targetContext: { get: async () => null, onChange: () => () => {} }
  }
}
const onNavigate = vi.fn()
const onOpenSettings = vi.fn()
const mount = (view: 'targets' | 'scope' = 'targets'): void => {
  renderTargetsView(view, { onNavigate, onOpenScopeSettings: onOpenSettings })
}
beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en'); onNavigate.mockReset(); onOpenSettings.mockReset() })
afterEach(() => cleanup())

it('shows both counts, and moves between the two fixed rows', async () => {
  install(async () => ({ scope: { targets: ['a'], excludeTargets: [] } }))
  mount()
  await waitFor(() => expect(screen.getAllByTestId('targets-filter-count')[0].textContent).toBe('5'))
  await waitFor(() => expect(screen.getByTestId('targets-observations-count').textContent).toBe('2'))
  fireEvent.click(screen.getByTestId('targets-row-observations'))
  expect(onNavigate).toHaveBeenCalledWith('scope')
  expect(screen.getByTestId('targets-row-all').getAttribute('aria-current')).toBe('true')
})

it('says the rules are set, and lists them', async () => {
  install(async () => ({ scope: { targets: ['a', 'b', 'c'], excludeTargets: ['x'] } }))
  mount()
  expect(await screen.findByText('Scope rules are set')).toBeTruthy()
  expect(screen.getAllByTestId('scope-rule').map((r) => `${r.dataset.kind}:${r.dataset.rule}`)).toEqual(['allow:a', 'allow:b', 'allow:c', 'exclude:x'])
})

it('says scope is not set, and offers the settings', async () => {
  install(async () => ({ scope: { targets: [], excludeTargets: [] } }))
  mount()
  expect(await screen.findByText('Scope is not set')).toBeTruthy()
  // Not set has no count to give: a dash, not a 0 that reads as a measurement.
  expect(screen.getByTestId('targets-observations-count').textContent).toBe('—')
  fireEvent.click(screen.getByTestId('targets-scope-settings'))
  expect(onOpenSettings).toHaveBeenCalledOnce()
})

it('a failed read is not "not set", and retrying recovers', async () => {
  let fail = true
  install(async () => { if (fail) throw new Error('refused'); return { scope: { targets: ['a'], excludeTargets: [] } } })
  mount()
  expect(await screen.findByText('Scope rules could not be read')).toBeTruthy()
  expect(screen.queryByText('Scope is not set')).toBeNull()
  expect(screen.getByTestId('targets-observations-count').textContent).toBe('—')
  fail = false
  fireEvent.click(screen.getByTestId('scope-context-retry'))
  expect(await screen.findByText('Scope rules are set')).toBeTruthy()
})
