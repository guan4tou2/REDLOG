// @vitest-environment jsdom
//
// C3.2(a) PR B2d-2: the re-export dialog. Each state, the choice it sends,
// and the buttons in the view banner and the bundle views list that open it.
// Synthetic bridge answers.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { I18nProvider } = await import('../src/renderer/src/i18n')
const { ReexportDialog } = await import('../src/renderer/src/components/ReexportDialog')
const { BundleViewsList } = await import('../src/renderer/src/components/BundleViewsList')
const { BundleViewBanner } = await import('../src/renderer/src/components/BundleViewBanner')
const { BundleViewProvider } = await import('../src/renderer/src/lib/bundleView')

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const FP = 'ab'.repeat(32)
const choices = (over: Record<string, unknown> = {}) => ({
  ok: true, sourceSigned: true, operators: [{ id: 'alice', fingerprint: FP }, { id: 'bob', fingerprint: 'cd'.repeat(32) }],
  defaultOperatorId: 'bob', projects: [{ id: 'p1', name: 'Recent project' }, { id: 'p2', name: 'Older project' }], defaultProjectId: 'p1', blocked: null, ...over,
})

function bridge(over: Record<string, unknown> = {}) {
  const api = {
    project: { active: vi.fn(async () => null) },
    bundleView: {
      list: vi.fn(async () => [{ id: A, summary: null }]),
      reexportSigners: vi.fn(async () => choices()),
      reexport: vi.fn(async () => ({ ok: true, folder: 'bundle-reexport-2026', signed: true })),
      reexportCancel: vi.fn(async () => ({ ok: true })),
      ...over,
    },
  }
  ;(window as unknown as { redlog: unknown }).redlog = api
  return api
}
const draw = (onClose = vi.fn()) => render(<I18nProvider><ReexportDialog viewId={A} onClose={onClose} /></I18nProvider>)
const result = () => screen.getByTestId('reexport-result')
const start = () => screen.getByTestId('reexport-start') as HTMLButtonElement

afterEach(() => { cleanup() })

describe('the re-export dialog', () => {
  it('loading, then the signer (default selected, fingerprint shown), the mask source and both notices', async () => {
    let answer: (v: unknown) => void = () => {}
    bridge({ reexportSigners: vi.fn(() => new Promise((r) => { answer = r })) })
    draw()
    expect(screen.getByTestId('reexport-status').getAttribute('data-state')).toBe('loading')
    expect(start().disabled).toBe(true)
    await act(async () => { answer(choices()) })
    const operator = screen.getByTestId('reexport-operator') as HTMLSelectElement
    expect(operator.value).toBe('bob')
    expect(operator.options[0].textContent).toBe(`alice  sha256:${FP.slice(0, 16)}`)
    expect(operator.options[0].title).toBe(`sha256:${FP}`)
    const mask = screen.getByTestId('reexport-mask-source') as HTMLSelectElement
    expect(mask.value).toBe('p1')
    expect([...mask.options].map((o) => o.textContent)).toEqual(['Recent project', 'Older project', 'Built-in rules only'])
    expect(screen.getByTestId('reexport-attachments').textContent).toBe('Mask rules apply to rows and to text bodies. Screenshots, recordings, artifacts and bodies stored as bytes are copied as imported.')
    expect(screen.getByTestId('reexport-logged').textContent).toContain('Logged rows are carried as the source sealed them.')
    expect(screen.getByTestId('reexport-dialog').textContent).toContain('the source\'s exporter applied its own')
    expect(screen.getByTestId('reexport-dialog').textContent).toContain('The source\'s scope and selection stand, and its stubs, redacted rows and logged rows are checked against the source\'s seal with the source\'s key.')
    expect(start().disabled).toBe(false)
  })

  it('sends the choice, and shows the folder it made', async () => {
    const api = bridge()
    draw()
    await waitFor(() => expect(start().disabled).toBe(false))
    fireEvent.change(screen.getByTestId('reexport-operator'), { target: { value: 'alice' } })
    fireEvent.change(screen.getByTestId('reexport-mask-source'), { target: { value: '' } })
    fireEvent.click(start())
    await waitFor(() => expect(result().getAttribute('data-state')).toBe('done'))
    expect(api.bundleView.reexport).toHaveBeenCalledWith(A, { operatorId: 'alice', maskProjectId: null })
    expect(result().textContent).toBe('Re-exported to the folder bundle-reexport-2026.')
    expect(screen.queryByTestId('reexport-start')).toBeNull()
  })

  it('unsigned: no selector, says why, and sends no signer', async () => {
    const api = bridge({ reexportSigners: vi.fn(async () => choices({ sourceSigned: false })), reexport: vi.fn(async () => ({ ok: true, folder: 'f', signed: false })) })
    draw()
    await waitFor(() => expect(screen.getByTestId('reexport-unsigned')).toBeTruthy())
    expect(screen.queryByTestId('reexport-operator')).toBeNull()
    fireEvent.click(start())
    await waitFor(() => expect(result().textContent).toBe('Re-exported, unsigned, to the folder f.'))
    expect(api.bundleView.reexport).toHaveBeenCalledWith(A, { operatorId: null, maskProjectId: 'p1' })
  })

  it('a signed source with no key here: says the re-export verifies weaker, and runs only once Export unsigned anyway is ticked', async () => {
    const api = bridge({ reexportSigners: vi.fn(async () => choices({ operators: [], defaultOperatorId: null })), reexport: vi.fn(async () => ({ ok: true, folder: 'f', signed: false })) })
    draw()
    await waitFor(() => expect(screen.getByTestId('reexport-unsigned').getAttribute('data-weaker')).toBe('true'))
    expect(screen.getByTestId('reexport-unsigned').textContent).toContain('weaker than the source\'s verdict')
    expect(start().disabled).toBe(true)
    fireEvent.click(screen.getByTestId('reexport-unsigned-anyway'))
    expect(start().disabled).toBe(false)
    fireEvent.click(start())
    await waitFor(() => expect(result().getAttribute('data-state')).toBe('done'))
    expect(api.bundleView.reexport).toHaveBeenCalledWith(A, { operatorId: null, maskProjectId: 'p1', unsignedAnyway: true })
  })

  it('a re-export of a re-export: says so before any folder is picked, and the button is disabled', async () => {
    const api = bridge({ reexportSigners: vi.fn(async () => choices({ blocked: 'source-nested' })) })
    draw()
    await waitFor(() => expect(screen.getByTestId('reexport-blocked').textContent).toBe('This bundle is a re-export that carries its source\'s export, so it can\'t be re-exported again.'))
    expect(start().disabled).toBe(true)
    fireEvent.click(start())
    expect(api.bundleView.reexport).not.toHaveBeenCalled()
  })

  it('running: Cancel goes to main, and the cancelled answer is said', async () => {
    let answer: (v: unknown) => void = () => {}
    const api = bridge({ reexport: vi.fn(() => new Promise((r) => { answer = r })) })
    const onClose = vi.fn()
    draw(onClose)
    await waitFor(() => expect(start().disabled).toBe(false))
    fireEvent.click(start())
    await waitFor(() => expect(result().getAttribute('data-state')).toBe('running'))
    expect((screen.getByTestId('reexport-operator') as HTMLSelectElement).disabled).toBe(true)
    fireEvent.click(screen.getByTestId('reexport-cancel'))
    expect(api.bundleView.reexportCancel).toHaveBeenCalled()
    await act(async () => { answer({ ok: false, error: 'cancelled' }) })
    expect(result().getAttribute('data-state')).toBe('cancelled')
    fireEvent.click(screen.getByTestId('reexport-close'))
    expect(onClose).toHaveBeenCalled()
  })

  it('a refusal is one plain sentence for its code; any other failure is said without detail; no folder picked goes back', async () => {
    const reexport = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: 'output-forbidden' })
      .mockResolvedValueOnce({ ok: false, error: 'reexport-failed' })
      .mockResolvedValueOnce({ ok: false, error: 'not-picked' })
      .mockRejectedValueOnce(new Error('/Users/x/secret'))
    bridge({ reexport })
    draw()
    await waitFor(() => expect(start().disabled).toBe(false))
    fireEvent.click(start())
    await waitFor(() => expect(result().getAttribute('data-error')).toBe('output-forbidden'))
    expect(result().textContent).toContain('Choose another folder')
    fireEvent.click(start())
    await waitFor(() => expect(result().getAttribute('data-state')).toBe('failed'))
    fireEvent.click(start())
    await waitFor(() => expect(screen.queryByTestId('reexport-result')).toBeNull())
    fireEvent.click(start())
    await waitFor(() => expect(result().getAttribute('data-state')).toBe('failed'))
    expect(screen.getByTestId('reexport-dialog').textContent).not.toContain('/Users/x')
  })

  it('options that cannot be read: an error with Retry; a view that is gone: says so', async () => {
    const reexportSigners = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(choices())
    bridge({ reexportSigners })
    draw()
    await waitFor(() => expect(screen.getByTestId('reexport-status').getAttribute('data-state')).toBe('load-failed'))
    fireEvent.click(screen.getByText('Retry'))
    await waitFor(() => expect(screen.getByTestId('reexport-operator')).toBeTruthy())
    cleanup()
    bridge({ reexportSigners: vi.fn(async () => ({ ok: false, error: 'not-found' })) })
    draw()
    await waitFor(() => expect(screen.getByTestId('reexport-status').getAttribute('data-state')).toBe('not-found'))
    expect(start().disabled).toBe(true)
  })
})

describe('where it opens', () => {
  it('the open view\'s banner has Re-export, which opens the dialog for the open view', async () => {
    const api = bridge({
      info: vi.fn(async () => ({ id: A, summary: { v: 2, completedAt: 1, category: 'verified', signers: [], signersMore: 0, keyChanges: [], keyChangesMore: 0, rows: 1, stubs: 0, inexact: 0 } })),
      withheld: vi.fn(async () => ({ stubs: [], total: 0 })),
      inexact: vi.fn(async () => ({})),
    })
    render(<I18nProvider><BundleViewProvider projectId={`view-${A}`}><BundleViewBanner onClose={vi.fn(async () => true)} /></BundleViewProvider></I18nProvider>)
    fireEvent.click(await screen.findByTestId('bundle-view-reexport'))
    await waitFor(() => expect(screen.getByTestId('reexport-dialog')).toBeTruthy())
    expect(api.bundleView.reexportSigners).toHaveBeenCalledWith(A)
    // Close view waits while the dialog is open.
    expect((screen.getByTestId('bundle-view-close') as HTMLButtonElement).disabled).toBe(true)
  })

  it('each row of the bundle views list has Re-export, which opens the dialog for that view', async () => {
    const api = bridge()
    render(<I18nProvider><BundleViewsList disabled={false} onOpened={vi.fn()} /></I18nProvider>)
    await waitFor(() => expect(screen.getByTestId('bundle-view-reexport')).toBeTruthy())
    fireEvent.click(screen.getByTestId('bundle-view-reexport'))
    await waitFor(() => expect(screen.getByTestId('reexport-dialog')).toBeTruthy())
    expect(api.bundleView.reexportSigners).toHaveBeenCalledWith(A)
  })
})
