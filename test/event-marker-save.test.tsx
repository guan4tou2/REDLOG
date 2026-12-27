// @vitest-environment jsdom
// Marking a finding is the core action, so its failure must be loud and
// must not cost the operator what they typed. The row's own shape (anchor,
// disclosure, Escape) is asserted in mark-line.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const toast = vi.fn()
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: (...a: unknown[]) => toast(...a) }))
vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))

import EventMarker from '../src/renderer/src/components/EventMarker'

const create = vi.fn()
const capture = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { redlog: unknown }).redlog = {
    cdp: { getTab: vi.fn().mockResolvedValue(null) },
    targetContext: { get: async () => null, set: async () => ({ ok: true, target: null }), onChange: () => () => {} },
    marker: { create },
    screenshot: { capture }
  }
})
afterEach(cleanup)

const field = (): HTMLInputElement => screen.getByPlaceholderText('marker.placeholder') as HTMLInputElement
const typeTitle = (text: string): void => { fireEvent.change(field(), { target: { value: text } }) }
const save = (): void => { fireEvent.keyDown(field(), { key: 'Enter' }) }
const openOptions = (): void => { fireEvent.click(screen.getByRole('button', { name: 'marker.options' })) }

describe('the stored title', () => {
  it('is what the operator typed, trimmed', async () => {
    create.mockResolvedValue({ id: 'm1' })
    capture.mockResolvedValue(null)
    render(<EventMarker onClose={vi.fn()} />)
    typeTitle('  got a shell ')
    save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0].title).toBe('got a shell')
  })
})

describe('saving a new marker', () => {
  it('keeps the row and the draft when the save fails, and says so', async () => {
    create.mockRejectedValue(new Error('db locked'))
    const onClose = vi.fn()
    render(<EventMarker onClose={onClose} />)
    typeTitle('got a shell')
    save()
    await waitFor(() => expect(toast).toHaveBeenCalledWith('marker.saveFailed', expect.objectContaining({ type: 'error', detail: 'db locked' })))
    expect(onClose).not.toHaveBeenCalled()
    expect(field().value).toBe('got a shell')
    // The input is usable again.
    expect(field().readOnly).toBe(false)
  })

  it('confirms a save, and reports a failed screenshot separately without undoing the marker', async () => {
    create.mockResolvedValue({ id: 'm1' })
    capture.mockRejectedValue(new Error('no display'))
    const onClose = vi.fn()
    render(<EventMarker onClose={onClose} />)
    openOptions()
    fireEvent.click(screen.getByRole('checkbox'))
    typeTitle('x')
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('marker.saved'), 'success')
    expect(toast).toHaveBeenCalledWith('marker.screenshotFailed', expect.objectContaining({ type: 'warning', why: 'no display' }))
  })

  it('opens with the kept draft, notes included', () => {
    render(<EventMarker onClose={() => {}} draft={{ title: 'draft', notes: 'n1' }} />)
    expect(field().value).toBe('draft')
    expect((screen.getByRole('textbox', { name: 'marker.field.notes' }) as HTMLInputElement).value).toBe('n1')
  })

  it('hands the typed title and notes to its owner on Escape', () => {
    const onDraftChange = vi.fn()
    render(<EventMarker onClose={vi.fn()} onDraftChange={onDraftChange} />)
    typeTitle('draft')
    openOptions()
    fireEvent.change(screen.getByRole('textbox', { name: 'marker.field.notes' }), { target: { value: 'n1' } })
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(onDraftChange).toHaveBeenLastCalledWith({ title: 'draft', notes: 'n1' })
  })

  it('does not attach a screenshot unless the box is ticked', async () => {
    create.mockResolvedValue({ id: 'm1' })
    capture.mockResolvedValue({})
    render(<EventMarker onClose={vi.fn()} />)
    openOptions()
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    typeTitle('x')
    save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(capture).not.toHaveBeenCalled()
  })

  it('a save drops the kept draft', async () => {
    create.mockResolvedValue({ id: 'm1' })
    capture.mockResolvedValue(null)
    const onDraftChange = vi.fn()
    render(<EventMarker onClose={vi.fn()} draft={{ title: 'draft', notes: '' }} onDraftChange={onDraftChange} />)
    save()
    await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith(null))
  })

  it('does not save on the Enter that confirms an input-method composition', () => {
    render(<EventMarker onClose={() => {}} />)
    typeTitle('にほんご')
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 })
    expect(create).not.toHaveBeenCalled()
    create.mockResolvedValue({ id: 'm1' })
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('closes on Escape and keeps the typed draft, and ignores the Escape that cancels a composition', () => {
    const onClose = vi.fn()
    const onDraftChange = vi.fn()
    render(<EventMarker onClose={onClose} onDraftChange={onDraftChange} />)
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true })
    fireEvent.keyDown(field(), { key: 'Escape', keyCode: 229 })
    expect(onClose).not.toHaveBeenCalled()
    typeTitle('draft')
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onDraftChange).toHaveBeenLastCalledWith({ title: 'draft', notes: '' })
    typeTitle('')
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onDraftChange).toHaveBeenLastCalledWith(null)
  })
})

describe('the type (UI v2 §13.6, Spec 081)', () => {
  it('writes a plain mark with no category unless Cleanup to-do is chosen', async () => {
    create.mockResolvedValue({ id: 'm1' })
    render(<EventMarker onClose={vi.fn()} />)
    expect(screen.getByRole('radio', { name: 'marker.kind.mark' }).getAttribute('aria-checked')).toBe('true')
    typeTitle('found admin panel')
    save()
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create.mock.calls[0][0]).not.toHaveProperty('category')
  })

  it('writes category cleanup for a cleanup to-do', async () => {
    create.mockResolvedValue({ id: 'm2' })
    render(<EventMarker onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('radio', { name: 'marker.kind.cleanup' }))
    expect(screen.getByRole('radio', { name: 'marker.kind.cleanup' }).getAttribute('aria-checked')).toBe('true')
    typeTitle('Delete /var/www/html/shell.php')
    save()
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create.mock.calls[0][0]).toMatchObject({ title: 'Delete /var/www/html/shell.php', category: 'cleanup' })
  })

  it('moves the check and the focus between the two types with the arrow keys (WAI-ARIA radio)', () => {
    render(<EventMarker onClose={vi.fn()} />)
    const mark = screen.getByRole('radio', { name: 'marker.kind.mark' })
    const cleanup = screen.getByRole('radio', { name: 'marker.kind.cleanup' })
    mark.focus()
    fireEvent.keyDown(mark, { key: 'ArrowRight' })
    expect(cleanup.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(cleanup)
    expect(cleanup.tabIndex).toBe(0)
    fireEvent.keyDown(cleanup, { key: 'ArrowLeft' })
    expect(mark.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(mark)
  })
})
