// @vitest-environment jsdom
//
// The project list is the first thing an operator touches. It used to be a
// <div onClick> — a row that looks pressable but cannot be reached with Tab —
// and the only focused control on the screen was always "create a project",
// even for someone who came back to open one.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectPicker from '../src/renderer/src/components/ProjectPicker'
import { ToastContainer } from '../src/renderer/src/components/Toast'
import { I18nProvider } from '../src/renderer/src/i18n'

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear() })

const project = (id: string, name: string) => ({ id, name, createdAt: 1, lastOpened: 2, path: `/tmp/${id}`, dbSize: 1024 })

function mount(opts: { projects?: ReturnType<typeof project>[]; rename?: () => Promise<unknown> } = {}) {
  const open = vi.fn(async () => project('p1', 'Proj'))
  ;(window as unknown as { redlog: unknown }).redlog = {
    project: {
      list: async () => opts.projects ?? [],
      create: async (name: string) => project('new', name),
      open,
      delete: async () => true,
      rename: opts.rename ?? (async () => ({ ok: true }))
    },
    config: { importProfile: async () => ({ status: 'cancelled' }), get: async () => ({}), save: async () => true },
    ip: { getStatus: async () => ({ internalIP: null }) }
  }
  render(<I18nProvider><ProjectPicker onProjectOpen={vi.fn()} /><ToastContainer /></I18nProvider>)
  return { open }
}

describe('project list', () => {
  it('opens a project from a real button, so Tab and Enter work', async () => {
    const { open } = mount({ projects: [project('p1', 'Proj')] })
    const row = await screen.findByRole('button', { name: 'Proj' })
    fireEvent.keyDown(row, { key: 'Enter' })
    await waitFor(() => expect(open).toHaveBeenCalledWith('p1'))
  })

  it('opens on a single click anywhere on the row, once', async () => {
    const { open } = mount({ projects: [project('p1', 'Proj'), project('p2', 'Other')] })
    const second = await screen.findByRole('button', { name: 'Other' })
    fireEvent.click(second.closest('[role="option"]') as HTMLElement)
    await waitFor(() => expect(open).toHaveBeenCalledWith('p2'))
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('a double click opens once', async () => {
    const { open } = mount({ projects: [project('p1', 'Proj')] })
    const row = (await screen.findByRole('button', { name: 'Proj' })).closest('[role="option"]') as HTMLElement
    fireEvent.click(row); fireEvent.click(row); fireEvent.doubleClick(row)
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1))
  })

  it('rename and delete on a row do not open it', async () => {
    const { open } = mount({ projects: [project('p1', 'Proj')] })
    const rename = await screen.findByRole('button', { name: 'Rename' })
    const remove = screen.getByRole('button', { name: 'Delete project' })
    expect(rename.getAttribute('title')).toBe('Rename')
    expect(remove.getAttribute('title')).toBe('Delete project')
    expect(remove.textContent).toBe('Delete project')
    fireEvent.click(rename)
    fireEvent.click(screen.getByDisplayValue('Proj'))
    fireEvent.click(remove)
    await Promise.resolve()
    expect(open).not.toHaveBeenCalled()
  })

  it('carries no double-click hint', async () => {
    mount({ projects: [project('p1', 'Proj')] })
    expect((await screen.findByRole('button', { name: 'Proj' })).getAttribute('title')).toBeNull()
  })

  it('moves the selection with the arrows and opens the selected row with Enter', async () => {
    const { open } = mount({ projects: [project('p1', 'Proj'), project('p2', 'Other')] })
    const first = await screen.findByRole('button', { name: 'Proj' })
    expect(first.closest('[role="option"]')?.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    const second = screen.getByRole('button', { name: 'Other' })
    expect(second.closest('[role="option"]')?.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(second, { key: 'Enter' })
    await waitFor(() => expect(open).toHaveBeenCalledWith('p2'))
  })

  it('does not steal focus into "create" when there is something to open', async () => {
    mount({ projects: [project('p1', 'Proj')] })
    await screen.findByRole('button', { name: 'Proj' })
    expect(screen.queryByPlaceholderText('e.g. Client-Pentest-Q3')).toBeNull()
  })

  it('focuses the name field when creating and restores the trigger on cancel', async () => {
    mount({ projects: [] })
    const trigger = screen.getByRole('button', { name: 'Create new project' })
    trigger.focus()
    fireEvent.click(trigger)
    const name = screen.getByPlaceholderText('e.g. Client-Pentest-Q3')
    await waitFor(() => expect(document.activeElement).toBe(name))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('says why a rename was refused instead of snapping back silently', async () => {
    mount({ projects: [project('p1', 'Proj')], rename: async () => ({ ok: false, error: 'locked by another window' }) })
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const field = screen.getByDisplayValue('Proj')
    fireEvent.change(field, { target: { value: 'Renamed' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(await screen.findByText('Could not rename the project')).toBeTruthy()
  })
  it('does not rename or cancel on the Enter and Escape that belong to an input method', async () => {
    const rename = vi.fn(async () => ({ ok: true }))
    mount({ projects: [project('p1', 'Proj')], rename })
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const field = screen.getByDisplayValue('Proj')
    fireEvent.change(field, { target: { value: 'にほんご' } })
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
    expect(rename).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('にほんご')).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(rename).toHaveBeenCalledTimes(1))
  })

  it('ignores repeated opens until the current open finishes', async () => {
    const { open } = mount({ projects: [project('p1', 'Proj')] })
    open.mockImplementation(() => new Promise(() => {}))
    const row = await screen.findByRole('button', { name: 'Proj' })
    fireEvent.click(row)
    fireEvent.click(row)
    expect(open).toHaveBeenCalledTimes(1)
    expect((row as HTMLButtonElement).disabled).toBe(true)
  })

  it('keeps duplicate names distinguishable by their paths', async () => {
    mount({ projects: [project('a', 'Same'), project('b', 'Same')] })
    await screen.findAllByRole('button', { name: 'Same' })
    expect(screen.getByText('/tmp/a')).toBeTruthy()
    expect(screen.getByText('/tmp/b')).toBeTruthy()
    // Stitch 01 / Spec 068 D1′: the search box is always there.
    expect(screen.queryByRole('searchbox')).not.toBeNull()
  })

})
