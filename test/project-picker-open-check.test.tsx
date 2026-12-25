// @vitest-environment jsdom
//
// Spec 073 FR-039a: while an open waits for the database check in the
// integrity worker, the picker says so, with the database size and the time
// so far (SQLite reports no progress, so there is no percentage), and offers
// Cancel while the check only reads. A rebuild cannot be cancelled.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectPicker from '../src/renderer/src/components/ProjectPicker'
import { ToastContainer } from '../src/renderer/src/components/Toast'
import { I18nProvider } from '../src/renderer/src/i18n'

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear() })

type Progress = { id: string; phase: 'checking' | 'repairing'; bytes: number }
const project = (id: string, name: string) => ({ id, name, createdAt: 1, lastOpened: 2, path: `/tmp/${id}` })

function mount() {
  let report: ((p: Progress) => void) | null = null
  let settle: ((v: unknown) => void) | null = null
  let fail: ((e: Error) => void) | null = null
  const open = vi.fn(() => new Promise((resolve, reject) => { settle = resolve; fail = reject }))
  const cancelOpen = vi.fn(async () => { settle?.({ cancelled: true, repaired: false }); return true })
  const onProjectOpen = vi.fn()
  ;(window as unknown as { redlog: unknown }).redlog = {
    project: {
      list: async () => [project('p1', 'Big Lab')],
      open,
      cancelOpen,
      onOpenCheck: (cb: (p: Progress) => void) => { report = cb; return () => { report = null } }
    },
    config: { importProfile: async () => ({ status: 'cancelled' }), get: async () => ({}), save: async () => true },
    ip: { getStatus: async () => ({ internalIP: null }) }
  }
  render(<I18nProvider><ProjectPicker onProjectOpen={onProjectOpen} /><ToastContainer /></I18nProvider>)
  return { open, cancelOpen, onProjectOpen, report: (p: Progress) => act(() => report?.(p)), settle: (v: unknown) => act(() => settle?.(v)), fail: (e: Error) => act(() => fail?.(e)) }
}

describe('the picker while an open waits for the database check', () => {
  it('says nothing for a quick check, then shows the size, the time so far and Cancel', async () => {
    const ui = mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Big Lab' }))
    ui.report({ id: 'p1', phase: 'checking', bytes: 1.8 * 1024 ** 3 })
    expect(screen.queryByTestId('project-open-check')).toBeNull()
    const panel = await screen.findByTestId('project-open-check', {}, { timeout: 2000 })
    expect(panel.dataset.phase).toBe('checking')
    expect(panel.textContent).toContain('Checking the database of Big Lab (1.80 GB) before it opens.')
    expect(screen.getByRole('timer').textContent).toMatch(/^\d+ s elapsed$/)
    await waitFor(() => expect(screen.getByRole('timer').textContent).toBe('1 s elapsed'), { timeout: 2000 })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(ui.cancelOpen).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Did not open Big Lab')).toBeTruthy()
    expect(screen.getByText('The database check stopped before anything was written. The project is closed and unchanged.')).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId('project-open-check')).toBeNull())
    expect(ui.onProjectOpen).not.toHaveBeenCalled()
  })

  it('a rebuild says it cannot be cancelled and offers no Cancel', async () => {
    const ui = mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Big Lab' }))
    ui.report({ id: 'p1', phase: 'repairing', bytes: 40 * 1024 ** 2 })
    const panel = await screen.findByTestId('project-open-check', {}, { timeout: 2000 })
    expect(panel.dataset.phase).toBe('repairing')
    expect(panel.textContent).toContain('Rebuilding the damaged indexes of Big Lab (40.0 MB) before it opens.')
    expect(panel.textContent).toContain('This step cannot be cancelled.')
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    ui.settle(project('p1', 'Big Lab'))
    await waitFor(() => expect(ui.onProjectOpen).toHaveBeenCalledWith({ id: 'p1', name: 'Big Lab', readOnly: false }))
    expect(screen.queryByTestId('project-open-check')).toBeNull()
  })

  it('a damaged database is the open-failed toast, and the panel goes', async () => {
    const ui = mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Big Lab' }))
    ui.report({ id: 'p1', phase: 'checking', bytes: 1024 })
    await screen.findByTestId('project-open-check', {}, { timeout: 2000 })
    ui.fail(new Error("Error invoking remote method 'project:open': Error: [db-damaged] timeline.db failed its integrity check: Tree 5 page 9 cell 0: x"))
    expect(await screen.findByText(/The project database is damaged, so it was not opened/)).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId('project-open-check')).toBeNull())
    expect(ui.onProjectOpen).not.toHaveBeenCalled()
  })
})
