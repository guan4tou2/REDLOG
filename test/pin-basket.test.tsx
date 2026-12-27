// @vitest-environment jsdom
//
// C3.3b in the renderer: the basket store mirrors main and never claims a pin
// main refused; a component re-renders only for the slice it selected; the
// controls hold no state; and the export button opens the dialog on the
// basket as an explicit pick (UI v2 spec sections 9.3 and 13.1).

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ExportMenu } from '../src/renderer/src/components/ExportMenu'
import { ExportPinned, PinnedCount, PinToggle } from '../src/renderer/src/components/PinBasket'
import { capabilitiesFor } from '../src/core/export-capabilities'
import {
  getPinBasket, loadPins, pickedSubset, pinDisplay, resetPins, selectPinCount, setPins, togglePin, useIsPinned, usePinBasket
} from '../src/renderer/src/lib/pinBasket'

let pins: ReturnType<typeof vi.fn>
let setPinned: ReturnType<typeof vi.fn>
let resolve: ReturnType<typeof vi.fn>

function plan(request: ExportRequest): ResolvedExportPlan {
  return {
    id: 'p', fingerprint: 'fp', expiresAt: Date.now() + 60_000,
    request: { ...request, subset: request.subset ?? { kind: 'all' }, includeOutOfScope: false, scrubPii: false, scopeOnly: false, excludeAttachments: [], includeAttachments: [] },
    scopeFile: null, scopeFileState: 'none', scopeSnapshot: { targets: [], excludeTargets: [], personalDomains: [] },
    capabilities: capabilitiesFor(request.format), snapshot: { chainedMaxRowId: 1, loggedMaxRowId: 1, takenAt: 1 },
    counts: { examined: 3, included: 2, inScope: 2, outOfScope: 0, includedOutOfScope: 0, deliveredByDecision: 0, unanswered: 0, operatorExcluded: 1, cleared: 0, reclassified: 0, redacted: 0, attachmentsIncluded: 0, attachmentsMissing: 0, attachmentsUnattributed: 0, attachmentsExcludedByOperator: 0, unsupported: 0 },
    attachments: []
  }
}

beforeEach(() => {
  resetPins()
  localStorage.clear()
  pins = vi.fn(async () => ({ ok: true, ids: ['e1', 'e2', 'e3'], readOnly: false }))
  setPinned = vi.fn(async (ids: string[], pinned: boolean) => ({ ok: true, ids: pinned ? ['e1', 'e2', 'e3', ...ids] : ['e1', 'e2', 'e3'].filter((id) => !ids.includes(id)) }))
  resolve = vi.fn(async (request: ExportRequest) => ({ ok: true, plan: plan(request) }))
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { pins, setPinned },
    data: { recentExport: vi.fn(async () => ({ ok: true, delivery: null })), resolveExportPlan: resolve, executeExportPlan: vi.fn() }
  }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('the store', () => {
  it('loads a project\'s pins, and becomes what main returns after a change', async () => {
    await loadPins('eng-1')
    expect(getPinBasket()).toMatchObject({ projectId: 'eng-1', ids: ['e1', 'e2', 'e3'], status: 'ready', readOnly: false })
    expect(await setPins(['e9'], true)).toBe(true)
    expect(setPinned).toHaveBeenCalledWith(['e9'], true)
    expect(getPinBasket().ids).toEqual(['e1', 'e2', 'e3', 'e9'])
    expect(await togglePin('e2')).toBe(true)
    expect(setPinned).toHaveBeenLastCalledWith(['e2'], false)
  })

  it('a refusal leaves the basket as it was and says why', async () => {
    await loadPins('eng-1')
    setPinned.mockResolvedValueOnce({ ok: false, error: 'pin-limit' })
    expect(await setPins(['e9'], true)).toBe(false)
    expect(getPinBasket()).toMatchObject({ ids: ['e1', 'e2', 'e3'], error: 'pin-limit' })
  })

  it('in a read-only project nothing is asked of main', async () => {
    pins.mockResolvedValueOnce({ ok: true, ids: ['e1'], readOnly: true })
    await loadPins('eng-arch')
    expect(await setPins(['e2'], true)).toBe(false)
    expect(setPinned).not.toHaveBeenCalled()
    expect(getPinBasket()).toMatchObject({ ids: ['e1'], readOnly: true, error: 'project-read-only' })
  })

  it('main saying read-only marks the basket read-only', async () => {
    await loadPins('eng-1')
    setPinned.mockResolvedValueOnce({ ok: false, error: 'project-read-only' })
    await setPins(['e9'], true)
    expect(getPinBasket().readOnly).toBe(true)
  })

  it('an answer for the project left behind is dropped, and a switch clears the old basket first', async () => {
    let answer!: (v: unknown) => void
    pins.mockImplementationOnce(() => new Promise((r) => { answer = r }))
    const first = loadPins('eng-old')
    pins.mockResolvedValueOnce({ ok: true, ids: ['n1'], readOnly: false })
    const second = loadPins('eng-new')
    expect(getPinBasket()).toMatchObject({ projectId: 'eng-new', ids: [] })
    await second
    answer({ ok: true, ids: ['o1', 'o2'], readOnly: false })
    await first
    expect(getPinBasket()).toMatchObject({ projectId: 'eng-new', ids: ['n1'] })
  })

  it('a failed read is an error state, not an empty basket that looks loaded', async () => {
    pins.mockRejectedValueOnce(new Error('gone'))
    await loadPins('eng-1')
    expect(getPinBasket()).toMatchObject({ status: 'error', error: 'unavailable' })
    expect(pickedSubset()).toBeNull()
  })

  it('the pick is the ids as they are, for the project they were read from', async () => {
    expect(pickedSubset()).toBeNull()
    await loadPins('eng-1')
    expect(pickedSubset()).toEqual({ kind: 'picked', projectId: 'eng-1', eventIds: ['e1', 'e2', 'e3'] })
  })

  it('"do not deliver" wins over a pin in how a row reads', () => {
    expect(pinDisplay(false, true)).toBe('unpinned')
    expect(pinDisplay(true, false)).toBe('pinned')
    expect(pinDisplay(true, true)).toBe('pinned-not-delivered')
  })
})

describe('selector subscriptions', () => {
  it('a row re-renders only when its own pin changes', async () => {
    await loadPins('eng-1')
    const renders = { e1: 0, e7: 0, count: 0 }
    function Row({ id }: { id: 'e1' | 'e7' }): JSX.Element { renders[id]++; return <span data-testid={id}>{String(useIsPinned(id))}</span> }
    function Count(): JSX.Element { renders.count++; return <span data-testid="n">{usePinBasket(selectPinCount)}</span> }
    render(<><Row id="e1" /><Row id="e7" /><Count /></>)
    const start = { ...renders }
    await act(async () => { await setPins(['e9'], true) })
    expect(screen.getByTestId('n').textContent).toBe('4')
    expect(renders.e1).toBe(start.e1)
    expect(renders.e7).toBe(start.e7)
    expect(renders.count).toBe(start.count + 1)
    await act(async () => { await setPins(['e1'], false) })
    expect(screen.getByTestId('e1').textContent).toBe('false')
    expect(renders.e7).toBe(start.e7)
  })
})

describe('the controls', () => {
  const draw = (ui: JSX.Element): void => { render(<I18nProvider>{ui}</I18nProvider>) }

  it('the toggle says what it does, and is disabled with the reason in a read-only project', () => {
    const onToggle = vi.fn()
    draw(<><PinToggle pinned={false} onToggle={onToggle} /><PinToggle pinned readOnly onToggle={onToggle} /></>)
    const [free, locked] = screen.getAllByTestId('pin-toggle')
    expect(free.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(free)
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect((locked as HTMLButtonElement).disabled).toBe(true)
    expect(locked.getAttribute('title')).toBe('A read-only project cannot be changed')
  })

  it('a pinned row marked do-not-deliver says it is not delivered', () => {
    draw(<PinToggle pinned doNotDeliver onToggle={() => {}} />)
    const toggle = screen.getByTestId('pin-toggle')
    expect(toggle.getAttribute('data-pin-state')).toBe('pinned-not-delivered')
    expect(toggle.textContent).toBe('Not delivered')
  })

  it('the count chip shows N, and its loading and error states', () => {
    draw(<><PinnedCount count={3} active={false} onToggle={() => {}} /><PinnedCount count={0} active={false} loading onToggle={() => {}} /><PinnedCount count={0} active={false} error onToggle={() => {}} /></>)
    expect(screen.getAllByTestId('pinned-count').map((b) => b.textContent)).toEqual(['Pinned 3', 'Loading pins', 'Pins unavailable'])
  })

  it('export is disabled with nothing pinned', () => {
    draw(<ExportPinned count={0} />)
    expect((screen.getByTestId('export-pinned') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('the basket in the export dialog', () => {
  it('opens on the pinned rows as an explicit pick, never the whole project', async () => {
    await loadPins('eng-1')
    render(<I18nProvider><ExportMenu totalCount={9} /><ExportPinned count={3} /></I18nProvider>)
    fireEvent.click(screen.getByTestId('export-pinned'))
    await screen.findByTestId('export-confirm')
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve.mock.calls[0][0]).toMatchObject({ format: 'bundle', subset: { kind: 'picked', projectId: 'eng-1', eventIds: ['e1', 'e2', 'e3'] } })
    expect((screen.getByLabelText('Export range') as HTMLSelectElement).value).toBe('current')
    expect(screen.getByTestId('export-preview-subset').textContent).toBe('3 pinned rows')
    // HAR cannot carry a pick.
    expect(screen.queryByTestId('export-format-har')).toBeNull()
  })

  it('an empty basket opens nothing', async () => {
    pins.mockResolvedValueOnce({ ok: true, ids: [], readOnly: false })
    await loadPins('eng-1')
    render(<I18nProvider><ExportMenu totalCount={9} /></I18nProvider>)
    act(() => { window.dispatchEvent(new CustomEvent('redlog:open-export', { detail: { source: 'pinned' } })) })
    expect(resolve).not.toHaveBeenCalled()
  })
})
