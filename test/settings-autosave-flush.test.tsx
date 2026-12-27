// @vitest-environment jsdom
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '../src/renderer/src/components/Settings'
import { ToastContainer, toast } from '../src/renderer/src/components/Toast'
import { I18nProvider } from '../src/renderer/src/i18n'
import { closeProjectAfterSaves } from '../src/renderer/src/lib/pendingSaves'

// App renders Settings inside a sheet that unmounts it on close (and it was a
// page that unmounted on navigation before), so leaving it unmounts it. The 350ms autosave debounce cancelled its pending write in
// the effect cleanup, so a change made within 350ms of leaving the page was
// dropped — silently, with the operator having seen the control move.

const saves: Array<{ config: Record<string, unknown>; opts?: { expectProjectId?: string } }> = []
let saveResult: boolean | Promise<boolean> = true
let saveError: Error | null = null
/** The order main saw the calls in: `save` and `close`. */
const calls: string[] = []
let getConfig: () => Promise<unknown>
let activeProject = 'proj-a'
let disk: Record<string, unknown>

const CONFIG = {
  engagement: { id: 'proj-a', name: 'A' },
  operator: { id: 'op' },
  overlay: {},
  optionalCapture: {},
  screenshot: {},
  processMonitor: {},
  connectionMonitor: {},
  fileWatcher: {},
  scope: { targets: [], excludeTargets: [], personalDomains: [], warnOnViolation: true }
}

function installBridge(): void {
  const fallback = (): unknown => new Proxy({}, {
    get: (_t, prop: string) => (prop.startsWith('on') ? () => () => {} : async () => null)
  })
  const known: Record<string, unknown> = {
    platform: 'win32',
    config: {
      get: () => getConfig(),
      // Settings sends patches; `saves` records each one, and a successful
      // one answers with the file as main would now have it.
      patch: async (p: { ops: Array<{ path: string[]; value?: unknown }>; expectProjectId?: string }) => {
        calls.push('save')
        saves.push({ config: { ops: p.ops }, opts: { expectProjectId: p.expectProjectId } })
        if (saveError) throw saveError
        if (!(await saveResult)) return { ok: false, reason: 'invalid', error: 'refused' }
        const config = (await getConfig()) as Record<string, unknown>
        for (const op of p.ops) {
          let cur = config
          for (const k of op.path.slice(0, -1)) cur = (cur[k] ??= {}) as Record<string, unknown>
          cur[op.path[op.path.length - 1]] = op.value
        }
        disk = structuredClone(config)
        return { ok: true, config, revision: String(saves.length) }
      }
    },
    project: { active: async () => ({ id: activeProject, name: 'Active' }), close: async () => { calls.push('close') } },
    hooks: { detect: async () => [], install: async () => ({ success: true, message: '' }) },
    plugins: { list: async () => [], eventTypes: async () => [] },
    operators: { list: async () => [] }
  }
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy(known, {
    get: (target, prop: string) => (prop in target ? target[prop] : fallback())
  })
}

// The scope page includes the existing project identity fields; the bridge
// supplies the active project while these cases exercise config persistence.
/** Any edit that makes Settings mark itself dirty. */
const change = (el: HTMLInputElement): void => {
  if (el.type === 'checkbox') fireEvent.click(el)
  else fireEvent.change(el, { target: { value: `10.0.0.${Math.floor(Math.random() * 200) + 1}` } })
}

const mount = (): { unmount: () => void } =>
  render(<I18nProvider><Settings request={{ page: 'scope' }} /></I18nProvider>)

describe('the settings autosave does not lose a change on the way out', () => {
  beforeEach(() => {
    saves.length = 0
    calls.length = 0
    saveResult = true
    saveError = null
    activeProject = 'proj-a'
    disk = structuredClone(CONFIG)
    getConfig = async () => structuredClone(disk)
    installBridge()
  })
  // No fake timers. The debounce is 350ms, so real waits are enough, and
  // faking the clock here left this file failing at file level under a full
  // suite run while passing on its own — the component schedules its own
  // timeouts and the interaction was not worth the speed.
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  /** Wait for the initial config fetch to land: the form is rendered once it
   *  has, and until then Settings shows only a loading line. The control is
   *  the scope warning switch, asked for by kind: it is no longer the first
   *  field on the page, and the first text input (the scope tester) saves
   *  nothing. */
  const ready = async (): Promise<HTMLInputElement> =>
    await waitFor(() => {
      const el = document.querySelector('.flex-1 input[type="checkbox"]') as HTMLInputElement | null
      expect(el).not.toBeNull()
      return el!
    })

  it('flushes a pending write when the page is left inside the debounce', async () => {
    const view = mount()
    const toggle = await ready()
    change(toggle)
    expect(saves).toHaveLength(0)   // still inside the 350ms window

    view.unmount()
    await waitFor(() => expect(saves.length).toBeGreaterThan(0))
  })

  it('binds the write to the project the form was loaded from', async () => {
    mount()
    change(await ready())
    await waitFor(() => expect(saves).toHaveLength(1), { timeout: 3000 })
    expect(saves[0].opts?.expectProjectId).toBe('proj-a')
  })

  it('says when a save failed, and keeps the change so it can be retried', async () => {
    saveResult = false
    mount()
    change(await ready())
    expect(await screen.findByTestId('settings-save-failed', {}, { timeout: 3000 })).not.toBeNull()

    saveResult = true
    fireEvent.click(screen.getByRole('button', { name: /Retry|重試/ }))
    await waitFor(() => expect(screen.queryByTestId('settings-save-saved')).not.toBeNull())
  })

  it('clears only this project save error after a successful retry', async () => {
    saveError = new Error('EACCES')
    // One React root for the toasts and the page, as in App. With two roots
    // (a `render` each) the page's root committed the recovered draft while
    // the toast root had not yet applied the `dismissToast` made in the same
    // tick, and the stale toast was counted: 4 alerts, not 3, in CI runs
    // 51581195864, 51608504973 and 51718455489 on main.
    const page = (settings: boolean): JSX.Element => (
      <I18nProvider><ToastContainer />{settings && <Settings request={{ page: 'scope' }} />}</I18nProvider>
    )
    const view = render(page(true))
    act(() => {
      toast('Other project save failed', { type: 'error', key: 'settings-save:proj-b' })
      toast('Evidence export failed', 'error')
    })
    change(await ready())
    await screen.findByTestId('settings-save-failed', {}, { timeout: 3000 })
    // Section 1 also holds the retention group, whose own reads this bridge
    // does not answer: only the alerts outside the form are counted.
    const alerts = (): HTMLElement[] => screen.getAllByRole('alert').filter((el) => !el.closest('[data-testid="settings-content"]'))
    const expectSaveAlert = (): void => {
      expect(within(screen.getByTestId('settings-save-failed')).getByRole('alert')).toBeTruthy()
      expect(alerts()).toHaveLength(3)
    }
    expectSaveAlert()

    view.rerender(page(false))
    expect(alerts()).toHaveLength(3)
    view.rerender(page(true))
    await screen.findByTestId('settings-save-failed')
    expectSaveAlert()

    saveError = null
    saveResult = false
    fireEvent.click(screen.getByRole('button', { name: /Retry|重試/ }))
    await waitFor(() => expect(screen.queryByTestId('settings-save-failed')).not.toBeNull())
    expectSaveAlert()

    saveResult = true
    fireEvent.click(screen.getByRole('button', { name: /Retry|重試/ }))
    await waitFor(() => expect(screen.queryByTestId('settings-save-saved')).not.toBeNull())
    expect(within(screen.getByTestId('settings-save-saved')).getByRole('status')).toBeTruthy()
    expect(alerts()).toHaveLength(2)
    expect(screen.getByText('Other project save failed')).toBeTruthy()
    expect(screen.getByText('Evidence export failed')).toBeTruthy()
  })

  // #223: App awaited project.close() and only then unmounted Settings, so the
  // unmount flush reached main with no project open, was refused, and nothing
  // said so. These drive the same path App's close button takes.
  describe('closing the project', () => {
    it('writes the pending change to this project before closing it', async () => {
      const view = mount()
      change(await ready())
      expect(saves).toHaveLength(0)   // still inside the debounce

      expect(await closeProjectAfterSaves()).toBe(true)
      expect(calls).toEqual(['save', 'close'])
      expect(saves[0].opts?.expectProjectId).toBe('proj-a')
      // Unmounting afterwards finds nothing left to write.
      view.unmount()
      await new Promise((r) => setTimeout(r, 400))
      expect(saves).toHaveLength(1)
    })

    it('keeps the project open when the save fails, and saves on the next try', async () => {
      saveResult = false
      mount()
      change(await ready())
      expect(await closeProjectAfterSaves()).toBe(false)
      expect(calls).not.toContain('close')

      saveResult = true
      expect(await closeProjectAfterSaves()).toBe(true)
      expect(calls.at(-1)).toBe('close')
      expect(saves.at(-1)!.opts?.expectProjectId).toBe('proj-a')
    })

    it('closes straight away when nothing is pending', async () => {
      mount()
      await ready()
      expect(await closeProjectAfterSaves()).toBe(true)
      expect(calls).toEqual(['close'])
    })

    it('waits after unmount and saves a revert made while the first write was in flight', async () => {
      let release!: (ok: boolean) => void
      saveResult = new Promise((resolve) => { release = resolve })
      const view = mount()
      const toggle = await ready()
      change(toggle)
      await waitFor(() => expect(calls).toEqual(['save']))
      change(toggle)
      expect(toggle.checked).toBe(true)
      view.unmount()

      const closing = closeProjectAfterSaves()
      await Promise.resolve()
      expect(calls).toEqual(['save'])
      saveResult = true
      release(true)
      expect(await closing).toBe(true)
      expect(calls).toEqual(['save', 'save', 'close'])
      expect((disk.scope as { warnOnViolation: boolean }).warnOnViolation).toBe(true)
    })

    it('retains a failed detached draft for its own project only', async () => {
      saveResult = false
      const first = mount()
      change(await ready())
      await screen.findByTestId('settings-save-failed')
      first.unmount()
      expect(await closeProjectAfterSaves()).toBe(false)
      const projectA = disk

      activeProject = 'proj-b'
      disk = { ...structuredClone(CONFIG), engagement: { id: 'proj-b', name: 'B' } }
      const second = mount()
      expect((await ready()).checked).toBe(true)
      expect(await closeProjectAfterSaves()).toBe(true)
      second.unmount()

      activeProject = 'proj-a'
      disk = projectA
      mount()
      expect((await ready()).checked).toBe(false)
      expect(screen.getByTestId('settings-save-failed')).toBeTruthy()
      saveResult = true
      fireEvent.click(screen.getByRole('button', { name: /Retry|重試/ }))
      await screen.findByTestId('settings-save-saved')
    })
  })

  it('waits on quick remount and uses the first write result without sending it twice', async () => {
    let release!: (ok: boolean) => void
    saveResult = new Promise((resolve) => { release = resolve })
    const first = mount()
    change(await ready())
    await waitFor(() => expect(calls).toEqual(['save']))
    first.unmount()

    mount()
    await act(async () => {})
    expect(screen.queryByTestId('settings-content')).toBeNull()
    release(true)
    expect((await ready()).checked).toBe(false)
    expect(calls).toEqual(['save'])
  })

  it('says when the settings could not be read, and loads them on retry', async () => {
    let fail = true
    getConfig = async () => { if (fail) throw new Error('no config'); return structuredClone(CONFIG) }
    mount()
    expect(await screen.findByTestId('settings-load-failed')).not.toBeNull()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: /^(Retry|重試)$/ }))
    await ready()
    expect(screen.queryByTestId('settings-load-failed')).toBeNull()
  })

  // #223: under React.StrictMode the form is mounted, cleaned up and mounted
  // again. `live` only ever went false, so a save never showed its state.
  it('shows save state under React.StrictMode', async () => {
    render(<StrictMode><I18nProvider><Settings request={{ page: 'scope' }} /></I18nProvider></StrictMode>)
    change(await ready())
    await waitFor(() => expect(screen.queryByTestId('settings-save-saved')).not.toBeNull(), { timeout: 3000 })
  })
})
