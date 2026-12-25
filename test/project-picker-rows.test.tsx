// @vitest-environment jsdom
//
// The project list is the first thing an operator touches. It used to be a
// <div onClick> — a row that looks pressable but cannot be reached with Tab —
// and the only focused control on the screen was always "create a project",
// even for someone who came back to open one.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectPicker from '../src/renderer/src/components/ProjectPicker'
import { ConfirmDialogContainer } from '../src/renderer/src/components/ConfirmDialog'
import { ToastContainer } from '../src/renderer/src/components/Toast'
import { I18nProvider } from '../src/renderer/src/i18n'

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear() })

const project = (id: string, name: string) => ({ id, name, createdAt: 1, lastOpened: 2, path: `/tmp/${id}`, dbSize: 1024 })

function mount(opts: { projects?: ReturnType<typeof project>[]; rename?: () => Promise<unknown> } = {}) {
  const open = vi.fn(async () => project('p1', 'Proj'))
  const remove = vi.fn(async () => true)
  ;(window as unknown as { redlog: unknown }).redlog = {
    project: {
      list: async () => opts.projects ?? [],
      create: async (name: string) => project('new', name),
      open,
      delete: remove,
      rename: opts.rename ?? (async () => ({ ok: true }))
    },
    config: { importProfile: async () => ({ status: 'cancelled' }), get: async () => ({}), save: async () => true },
    ip: { getStatus: async () => ({ internalIP: null }) }
  }
  render(<I18nProvider><ProjectPicker onProjectOpen={vi.fn()} /><ToastContainer /><ConfirmDialogContainer /></I18nProvider>)
  return { open, remove }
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
    const trigger = await screen.findByRole('button', { name: 'Actions for Proj' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(trigger)
    const rename = screen.getByRole('menuitem', { name: 'Rename' })
    expect(document.activeElement).toBe(rename)
    fireEvent.keyDown(rename, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Archive' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Back up…' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Recover into a copy…' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete project' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rename)
    fireEvent.keyDown(rename, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete project' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    fireEvent.click(screen.getByDisplayValue('Proj'))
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

  it('keeps the name on a failed rename and clears the error after retry', async () => {
    const rename = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true })
    mount({ projects: [project('p1', 'Proj')], rename })
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Proj' }), { key: 'F2' })
    const field = screen.getByDisplayValue('Proj')
    fireEvent.change(field, { target: { value: 'Renamed' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(await screen.findByText('Could not rename the project')).toBeTruthy()
    fireEvent.keyDown(screen.getByDisplayValue('Renamed'), { key: 'Enter' })
    expect(await screen.findByRole('button', { name: 'Renamed' })).toBeTruthy()
    expect(screen.queryByText('Could not rename the project')).toBeNull()
    expect(rename).toHaveBeenCalledTimes(2)
  })
  it('does not rename or cancel on the Enter and Escape that belong to an input method', async () => {
    const rename = vi.fn(async () => ({ ok: true }))
    mount({ projects: [project('p1', 'Proj')], rename })
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Proj' }), { key: 'F2' })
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

  it('distinguishes duplicate names by folder ID without exposing the account path', async () => {
    const { remove } = mount({ projects: [project('a', 'Same'), project('b', 'Same')] })
    await screen.findByRole('button', { name: 'Same (a)' })
    expect(screen.getByRole('button', { name: 'Same (b)' })).toBeTruthy()
    expect(screen.getByText('a')).toBeTruthy()
    expect(screen.getByText('b')).toBeTruthy()
    expect(screen.getByTestId('project-list').textContent).not.toContain('/tmp/')
    // Stitch 01 / Spec 068 D1′: the search box is always there.
    expect(screen.queryByRole('searchbox')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Same (b)' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete project' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Delete Project?' }))
    expect(dialog.getByText(/Deleting Same \(b\) is permanent/)).toBeTruthy()
    expect(dialog.queryByText(/Same \(a\)/)).toBeNull()
    const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Delete permanently' })
    expect(confirm.disabled).toBe(true)
    expect(remove).not.toHaveBeenCalled()
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Same' } })
    fireEvent.click(confirm)
    await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith('b'))
  })

})
