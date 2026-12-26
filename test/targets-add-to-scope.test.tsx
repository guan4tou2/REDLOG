// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TargetView } from '../src/renderer/src/components/TargetView'
import { ToastContainer, UNDO_MS } from '../src/renderer/src/components/Toast'
import { FilterProvider } from '../src/renderer/src/lib/FilterContext'
import { I18nProvider } from '../src/renderer/src/i18n'
import { installTimelineBridge } from './helpers/timeline-bridge'
import { _resetShellState, setProjectReadOnly } from '../src/renderer/src/lib/shellStore'

// "Add to scope" on the Targets page read the whole config when the button was
// pressed and wrote the whole config back when the undo window closed, eight
// seconds later. A project switch in between put A's settings into B, and two
// targets added inside the window overwrote each other. The page now says which
// project it meant and which one target to add; the merge is the main
// process's, against the config as it is when the window closes.

const T0 = 1_700_000_000_000

interface Bridge { addTarget: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> }

function install(addTarget: (t: string, o?: { expectProjectId?: string }) => Promise<boolean | { ok: false; error: 'project-changed' }>): Bridge {
  installTimelineBridge()
  const r = (window as unknown as { redlog: Record<string, Record<string, unknown>> }).redlog
  r.events.aggregateTargets = async () => [
    { target: 'a.example', eventCount: 1, firstSeen: T0 - 5000, lastSeen: T0 },
    { target: 'b.example', eventCount: 1, firstSeen: T0 - 5000, lastSeen: T0 }
  ]
  const save = vi.fn(async () => true)
  const add = vi.fn(addTarget)
  r.config = { get: async () => ({ engagement: { id: 'eng-A' }, scope: { targets: ['10.0.0.1'], excludeTargets: [] } }), save }
  r.scope = { ...r.scope, isConfigured: async () => true, addTarget: add }
  return { addTarget: add, save }
}

const mountPage = (): void => {
  render(<I18nProvider><FilterProvider><ToastContainer /><TargetView /></FilterProvider></I18nProvider>)
}

// The action lives inside the expanded target (Spec 069 T019), not on every row.
const expandTarget = async (name: string): Promise<void> => {
  fireEvent.click(await screen.findByText(name))
  await screen.findByTestId('target-add-to-scope')
}

describe('adding a target to the scope from the Targets page', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); _resetShellState() })

  it('an archived project keeps add to scope and "work on this" in place, disabled, with the reason (UI v2 §10.2)', async () => {
    const b = install(async () => true)
    const r = (window as unknown as { redlog: Record<string, Record<string, unknown>> }).redlog
    const set = vi.fn(async () => ({ ok: false, target: null, error: 'project-archived' }))
    r.targetContext = { get: async () => null, onChange: () => () => {}, set }
    setProjectReadOnly(true)
    mountPage()
    await expandTarget('a.example')
    for (const id of ['target-add-to-scope', 'target-work-on']) {
      const button = screen.getByTestId(id) as HTMLButtonElement
      expect(button.disabled, id).toBe(true)
      expect(button.title, id).toMatch(/^(唯讀專案不能修改|A read-only project cannot be changed)$/)
      fireEvent.click(button)
    }
    await act(async () => { vi.advanceTimersByTime(UNDO_MS + 50) })
    expect(b.addTarget).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })

  it('sends one target and the project it was pressed in, after the undo window', async () => {
    const b = install(async () => true)
    mountPage()
    await expandTarget('a.example')
    await act(async () => { fireEvent.click(screen.getByTestId('target-add-to-scope')) })

    expect(b.addTarget, 'written before the undo window closed').not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(UNDO_MS + 50) })
    await waitFor(() => expect(b.addTarget).toHaveBeenCalledTimes(1))
    expect(b.addTarget).toHaveBeenCalledWith('a.example', { expectProjectId: 'eng-A' })
    // The page no longer writes the config itself.
    expect(b.save).not.toHaveBeenCalled()
  })

  it('two targets added inside one window are two single-target requests, not two whole configs', async () => {
    const b = install(async () => true)
    mountPage()
    await expandTarget('a.example')
    await act(async () => { fireEvent.click(screen.getByTestId('target-add-to-scope')) })
    // The first row is now in scope; the second is expanded in its place.
    fireEvent.click(screen.getByText('b.example'))
    await screen.findByTestId('target-add-to-scope')
    await act(async () => { fireEvent.click(screen.getByTestId('target-add-to-scope')) })
    await act(async () => { vi.advanceTimersByTime(UNDO_MS + 50) })
    await waitFor(() => expect(b.addTarget).toHaveBeenCalledTimes(2))
    expect(b.addTarget.mock.calls.map((c) => c[0]).sort()).toEqual(['a.example', 'b.example'])
    expect(b.save).not.toHaveBeenCalled()
  })

  it.each([
    ['the write failed', false],
    // #179: the main process's one answer for a project change. An object is
    // truthy; it must not read as a save.
    ['the project changed', { ok: false, error: 'project-changed' } as const]
  ])('takes the chip back and says so when %s', async (_why, answer) => {
    const b = install(async () => answer)
    const saved = vi.fn()
    window.addEventListener('redlog:config-saved', saved)
    mountPage()
    await expandTarget('a.example')
    await act(async () => { fireEvent.click(screen.getByTestId('target-add-to-scope')) })
    await act(async () => { vi.advanceTimersByTime(UNDO_MS + 50) })
    await waitFor(() => expect(b.addTarget).toHaveBeenCalled())
    // Out of scope again, and an error toast instead of a silent success.
    expect(await screen.findByText(/無法將 a\.example 加入範圍|Could not add a\.example to scope/)).not.toBeNull()
    // The row is out of scope again, so its action is offered again.
    expect(screen.getByTestId('target-add-to-scope')).not.toBeNull()
    expect(saved).not.toHaveBeenCalled()
    window.removeEventListener('redlog:config-saved', saved)
  })
})
