// @vitest-environment jsdom
//
// C3.2(a) PR B2e: the picker's list of bundle views. Loading, empty and
// failed states; open; delete after a confirmation, and what a failure says.
// Synthetic bridge answers.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const confirmSpy = vi.fn(async (..._a: unknown[]) => true)
vi.mock('../src/renderer/src/components/ConfirmDialog', async (orig) => ({
  ...(await orig<typeof import('../src/renderer/src/components/ConfirmDialog')>()), confirm: (...a: unknown[]) => confirmSpy(...a)
}))

const { I18nProvider } = await import('../src/renderer/src/i18n')
const { BundleViewsList } = await import('../src/renderer/src/components/BundleViewsList')

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const summary = (over: Record<string, unknown> = {}) => ({ v: 2, completedAt: Date.UTC(2026, 11, 20, 10), category: 'verified', signers: [], signersMore: 0, keyChanges: [], keyChangesMore: 0, rows: 12, stubs: 0, inexact: 0, ...over })

function bridge(over: Record<string, unknown> = {}) {
  const api = {
    project: { active: vi.fn(async () => ({ id: `view-${A}`, name: 'Bundle view', createdAt: 1, readOnly: true })) },
    bundleView: {
      list: vi.fn(async () => [{ id: A, summary: summary() }, { id: B, summary: summary({ category: 'notAuthenticated', completedAt: 0 }) }]),
      open: vi.fn(async (id: string) => ({ ok: true, id })),
      delete: vi.fn(async () => ({ ok: true })),
      ...over,
    },
  }
  ;(window as unknown as { redlog: unknown }).redlog = api
  return api
}

const draw = (onOpened = vi.fn(), disabled = false) => render(<I18nProvider><BundleViewsList disabled={disabled} onOpened={onOpened} /></I18nProvider>)
const rows = () => screen.getAllByTestId('bundle-view-row')
const state = () => screen.getByTestId('bundle-views-status').getAttribute('data-state')

afterEach(() => { cleanup(); confirmSpy.mockClear(); confirmSpy.mockImplementation(async () => true) })

describe('the bundle views list', () => {
  it('loading, then each view: its verdict, when it was imported and its rows', async () => {
    let answer: (v: unknown) => void = () => {}
    bridge({ list: vi.fn(() => new Promise((r) => { answer = r })) })
    draw()
    expect(state()).toBe('loading')
    answer([{ id: A, summary: summary() }, { id: B, summary: summary({ category: 'notAuthenticated', completedAt: 0 }) }])
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows()[0].textContent).toContain('Signed, consistent with the keys it carries')
    expect(rows()[0].textContent).toMatch(/Imported 2026-12-20/)
    expect(rows()[0].textContent).toContain('12 rows')
    expect(rows()[1].textContent).toContain('Not signed')
    expect(rows()[1].textContent).toContain('Import date unknown')
  })

  it('empty: says how to get one', async () => {
    bridge({ list: vi.fn(async () => []) })
    draw()
    await waitFor(() => expect(state()).toBe('empty'))
    expect(screen.getByTestId('bundle-views-status').textContent).toBe('No bundle views. Import a bundle to open one read-only.')
  })

  it('a view whose summary is unreadable still lists, with the verdict unknown', async () => {
    bridge({ list: vi.fn(async () => [{ id: A, summary: null }]) })
    draw()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0].textContent).toContain('Verdict could not be read')
  })

  it('failed: an alert and Retry, which lists again', async () => {
    const api = bridge({ list: vi.fn().mockRejectedValueOnce(new Error('view-read-only')).mockResolvedValueOnce([]) })
    draw()
    await waitFor(() => expect(state()).toBe('failed'))
    expect(screen.getByRole('alert').textContent).toContain('Bundle views could not be listed.')
    fireEvent.click(screen.getByText('Retry'))
    await waitFor(() => expect(state()).toBe('empty'))
    expect(api.bundleView.list).toHaveBeenCalledTimes(2)
  })

  it('Open opens the view and hands the project over read-only', async () => {
    const onOpened = vi.fn()
    const api = bridge()
    draw(onOpened)
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(screen.getAllByTestId('bundle-view-open')[0])
    await waitFor(() => expect(onOpened).toHaveBeenCalledWith({ id: `view-${A}`, name: 'Bundle view', readOnly: true }))
    expect(api.bundleView.open).toHaveBeenCalledWith(A)
  })

  it('an open refused says why, on that row, with the problems as text', async () => {
    bridge({ open: vi.fn(async () => ({ ok: false, error: 'gate', problems: ['<img src=x onerror=alert(1)>'] })) })
    draw()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(screen.getAllByTestId('bundle-view-open')[1])
    const error = await screen.findByTestId('bundle-view-row-error')
    expect(rows()[1].contains(error)).toBe(true)
    expect(error.textContent).toContain("a check of the app's channels failed")
    expect(error.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(document.querySelector('img')).toBeNull()
  })

  it('Delete asks first, as irreversible; a no deletes nothing', async () => {
    confirmSpy.mockImplementation(async () => false)
    const api = bridge()
    draw()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(screen.getAllByTestId('bundle-view-delete')[0])
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled())
    const [title, message, irreversible] = confirmSpy.mock.calls[0]
    expect(title).toBe('Delete this bundle view?')
    expect(message).toMatch(/^Imported 2026-12-20/)
    expect(message).toContain('this cannot be undone')
    expect(message).toContain('The original bundle folder is not touched.')
    expect(irreversible).toBe(true)
    expect(api.bundleView.delete).not.toHaveBeenCalled()
  })

  it('a confirmed delete removes the view and lists again', async () => {
    const api = bridge()
    api.bundleView.list.mockResolvedValueOnce([{ id: A, summary: summary() }, { id: B, summary: summary() }]).mockResolvedValueOnce([{ id: B, summary: summary() }])
    draw()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(screen.getAllByTestId('bundle-view-delete')[0])
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(api.bundleView.delete).toHaveBeenCalledWith(A)
    expect(rows()[0].getAttribute('data-view-id')).toBe(B)
  })

  it.each([
    ['refused', { delete: vi.fn(async () => ({ ok: false, error: 'busy' })) }],
    ['rejected', { delete: vi.fn(async () => { throw new Error('view-read-only') }) }],
  ])('a delete %s lists again and says so on the row (#464 review)', async (_label, over) => {
    const api = bridge(over)
    draw()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(screen.getAllByTestId('bundle-view-delete')[0])
    const error = await screen.findByTestId('bundle-view-row-error')
    expect(error.textContent).toBe('The view could not be deleted.')
    expect(api.bundleView.list).toHaveBeenCalledTimes(2)
    expect(rows()).toHaveLength(2)
    expect((screen.getAllByTestId('bundle-view-delete')[0] as HTMLButtonElement).disabled).toBe(false)
  })

  it('disabled while the picker is busy elsewhere', async () => {
    bridge()
    draw(vi.fn(), true)
    await waitFor(() => expect(rows()).toHaveLength(2))
    for (const b of [...screen.getAllByTestId('bundle-view-open'), ...screen.getAllByTestId('bundle-view-delete')]) expect((b as HTMLButtonElement).disabled).toBe(true)
  })
})
