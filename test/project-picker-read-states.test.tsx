// @vitest-environment jsdom
//
// #298 (read states). A rejected project list used to be swallowed with
// `projects` starting at [], so loading, "no projects" and "could not read the
// list" were the same blank card. They are three different things, and the
// third must not read as lost evidence: the projects are on disk, only the
// listing failed.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectPicker from '../src/renderer/src/components/ProjectPicker'
import { ConfirmDialogContainer } from '../src/renderer/src/components/ConfirmDialog'
import { I18nProvider } from '../src/renderer/src/i18n'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

const META = { id: 'p1', name: 'Client-Q3', createdAt: 1, lastOpened: 1, path: '/tmp/p1' }

function mount(list: () => Promise<unknown[]>, projectBridge?: {
  canRestoreIndex?: () => Promise<boolean>
  restoreIndex?: () => Promise<boolean>
  root?: () => Promise<string>
  availableBytes?: () => Promise<number>
}): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    project: { list, create: vi.fn(), open: async () => null, delete: async () => true, rename: async () => ({ ok: true }), ...projectBridge },
    config: { importProfile: async () => ({ status: 'cancelled' }), get: async () => ({}), save: async () => true },
    ip: { getStatus: async () => ({ internalIP: null }) }
  }
  render(<I18nProvider><ProjectPicker onProjectOpen={vi.fn()} /><ConfirmDialogContainer /></I18nProvider>)
}

const status = (): HTMLElement => screen.getByTestId('project-list-status')

describe('project list read state', () => {
  it('stays silent for 300ms, then shows a spinner and after 2s shows the skeleton with status', () => {
    vi.useFakeTimers()
    mount(() => new Promise(() => {}))
    act(() => { vi.advanceTimersByTime(299) })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByTestId('project-search-count')).toBeNull()

    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('status').textContent).toContain('Reading the project list')
    expect(screen.getByRole('status').querySelector('.animate-spin-slow')).not.toBeNull()

    act(() => { vi.advanceTimersByTime(1700) })
    expect(screen.getByRole('status').textContent).toContain('Reading the project list')
    expect(screen.getByTestId('project-picker').querySelector('.animate-spin-slow')).toBeNull()
    // The skeleton is static (UI v2 design bans: no pulse), and keeps its place.
    const skeleton = screen.getByTestId('project-picker').querySelector('[aria-hidden="true"][data-testid="loading-skeleton"]')
    expect(skeleton).not.toBeNull()
    expect(skeleton!.className).not.toMatch(/animate-/)
    expect(screen.queryByTestId('project-search-count')).toBeNull()
  })

  it('an empty answer is its own state', async () => {
    mount(async () => [])
    await waitFor(() => expect(status().getAttribute('data-state')).toBe('empty'))
    expect(screen.queryByTestId('project-search-count')).toBeNull()
  })

  it('keeps one primary action and no redundant search in the empty state', async () => {
    mount(async () => [])
    await waitFor(() => expect(status().getAttribute('data-state')).toBe('empty'))
    expect(screen.getByTestId('project-picker').querySelector('kbd')).toBeNull()
    expect(screen.queryByTestId('project-search')).toBeNull()
    expect(screen.getByTestId('project-new')).toBeTruthy()
  })

  it('a rejected list is a failure that does not claim evidence is lost, and can be retried', async () => {
    const list = vi.fn()
      .mockRejectedValueOnce(new Error('EACCES: projects dir'))
      .mockResolvedValue([META])
    mount(list)

    await waitFor(() => expect(status().getAttribute('data-state')).toBe('failed'))
    expect(status().getAttribute('role')).toBe('alert')
    expect(status().textContent).toContain('Check access to the storage folder')
    expect(status().textContent).not.toContain('EACCES')
    expect(status().textContent).not.toMatch(/lost|missing|gone|deleted/i)
    expect(status().textContent).not.toMatch(/no projects/i)
    expect(screen.queryByTestId('project-search-count')).toBeNull()
    expect(screen.getByTestId<HTMLButtonElement>('project-new').disabled).toBe(true)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Restore project list' })).toBeNull()

    fireEvent.click(within(status()).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Client-Q3')).not.toBeNull()
    expect(screen.queryByTestId('project-list-status')).toBeNull()
    expect(screen.queryByText('Reading the project list…')).toBeNull()
    expect(screen.getByTestId<HTMLButtonElement>('project-new').disabled).toBe(false)
    // The list renders before the recovery effect moves focus.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('searchbox')))
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('restores only after confirmation when main reports a usable backup', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('bad index')).mockResolvedValue([META])
    const restoreIndex = vi.fn(async () => true)
    mount(list, { canRestoreIndex: async () => true, restoreIndex })

    const restore = await screen.findByRole('button', { name: 'Restore project list' })
    fireEvent.click(restore)
    let dialog = within(screen.getByRole('dialog', { name: 'Restore from the list backup?' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect((restore as HTMLButtonElement).disabled).toBe(false))
    expect(restoreIndex).not.toHaveBeenCalled()

    fireEvent.click(restore)
    dialog = within(screen.getByRole('dialog', { name: 'Restore from the list backup?' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm' }))
    await screen.findByRole('button', { name: 'Client-Q3' })
    expect(restoreIndex).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('a loaded list shows no status at all', async () => {
    mount(async () => [META])
    expect(await screen.findByText('Client-Q3')).not.toBeNull()
    expect(screen.queryByTestId('project-list-status')).toBeNull()
  })

  it('shows a low-space warning even if the storage location could not be read', async () => {
    mount(async () => [], {
      root: async () => { throw new Error('unavailable') },
      availableBytes: async () => 1024
    })
    expect((await screen.findByRole('alert')).textContent).toContain('Low disk space')
    expect(screen.queryByTestId('project-picker-footer')).toBeNull()
  })
})
