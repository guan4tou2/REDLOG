// @vitest-environment jsdom
// The main window's mark action is one row, not a dialog (docs/records/2026-11-13
// 「標記」): with an event selected it cites that event, with none it marks now,
// and the page behind stays usable.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))
vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, string | number>) => (v?.time ? `${k} ${v.time}` : v?.target ? `${k} ${v.target}` : k) }) }))

import EventMarker from '../src/renderer/src/components/EventMarker'

const create = vi.fn()
const capture = vi.fn()
const getTarget = vi.fn()
const T = 1_700_000_000_000
const selected = { id: 'evt-1', ts: T, title: '$ gobuster dir -u http://10.10.10.5' }

beforeEach(() => {
  vi.clearAllMocks()
  create.mockResolvedValue({ id: 'm1' })
  capture.mockResolvedValue({})
  getTarget.mockResolvedValue(null)
  ;(window as unknown as { redlog: unknown }).redlog = {
    cdp: { getTab: vi.fn().mockResolvedValue(null) },
    targetContext: { get: getTarget, set: async () => ({ ok: true, target: null }), onChange: () => () => {} },
    marker: { create },
    screenshot: { capture }
  }
})
afterEach(cleanup)

const input = (): HTMLInputElement => screen.getByPlaceholderText('marker.placeholder') as HTMLInputElement
const type = (text: string): void => { fireEvent.change(input(), { target: { value: text } }) }
const enter = (): void => { fireEvent.keyDown(input(), { key: 'Enter' }) }
const openOptions = (): void => { fireEvent.click(screen.getByRole('button', { name: 'marker.options' })) }

describe('the mark row', () => {
  it('opens in the page: no dialog, no backdrop, focus in the input', () => {
    const { container } = render(<EventMarker onClose={vi.fn()} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(container.querySelector('.fixed, [aria-modal]')).toBeNull()
    expect(screen.getByTestId('mark-line')).toBeTruthy()
    expect(document.activeElement).toBe(input())
  })

  it('leaves the page behind usable: focus and keys outside the row do not close it', () => {
    const onClose = vi.fn()
    render(<><EventMarker onClose={onClose} /><input data-testid="page" /></>)
    const page = screen.getByTestId('page')
    page.focus()
    expect(document.activeElement).toBe(page)
    fireEvent.keyDown(page, { key: 'Escape' })
    fireEvent.click(page)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('names the selected event by its time and title, in full in the tooltip', () => {
    render(<EventMarker onClose={vi.fn()} anchor={selected} />)
    const anchor = screen.getByTestId('mark-anchor')
    expect(anchor.textContent).toContain(selected.title)
    expect(anchor.getAttribute('title')).toContain(selected.title)
  })

  it('Enter saves with the selected event as the anchor and closes', async () => {
    const onClose = vi.fn()
    render(<EventMarker onClose={onClose} anchor={selected} />)
    type('  403 on /backup  ')
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][0]).toMatchObject({ title: '403 on /backup', causes: ['evt-1'], atTimestamp: T })
  })

  it('with nothing selected it saves at now: no cause and no stamped time', async () => {
    const onClose = vi.fn()
    render(<EventMarker onClose={onClose} anchor={null} />)
    expect(screen.getByTestId('mark-anchor').textContent).toContain('marker.anchor.now')
    type('noted')
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    const sent = create.mock.calls[0][0]
    expect(sent.title).toBe('noted')
    expect(sent).not.toHaveProperty('causes')
    expect(sent).not.toHaveProperty('atTimestamp')
  })

  it('a time the operator pointed at wins over the selected event, and cites nothing', async () => {
    render(<EventMarker onClose={vi.fn()} anchor={selected} atTimestamp={T + 5000} />)
    type('dropped')
    enter()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0].atTimestamp).toBe(T + 5000)
    expect(create.mock.calls[0][0]).not.toHaveProperty('causes')
  })

  it('says which target a mark that cites nothing is recorded against, and claims none otherwise', async () => {
    getTarget.mockResolvedValue('10.10.11.24')
    const first = render(<EventMarker onClose={vi.fn()} />)
    expect((await screen.findByTestId('mark-target')).textContent).toContain('10.10.11.24')
    first.unmount()

    // Citing a selected event: the main process uses that row's target, which
    // this row does not know, so it names none.
    render(<EventMarker onClose={vi.fn()} anchor={selected} />)
    await waitFor(() => expect(getTarget).toHaveBeenCalledTimes(2))
    await getTarget.mock.results[1].value
    expect(screen.queryByTestId('mark-target')).toBeNull()
    cleanup()

    getTarget.mockResolvedValue(null)
    render(<EventMarker onClose={vi.fn()} />)
    await waitFor(() => expect(getTarget).toHaveBeenCalledTimes(3))
    await getTarget.mock.results[2].value
    expect(screen.queryByTestId('mark-target')).toBeNull()
  })

  it('Escape closes and keeps the draft', () => {
    const onClose = vi.fn()
    const onDraftChange = vi.fn()
    render(<EventMarker onClose={onClose} onDraftChange={onDraftChange} />)
    type('half a thought')
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onDraftChange).toHaveBeenLastCalledWith({ title: 'half a thought', notes: '' })
    expect(create).not.toHaveBeenCalled()
  })

  it('an empty input does not save', () => {
    const onClose = vi.fn()
    render(<EventMarker onClose={onClose} anchor={selected} />)
    enter()
    type('   ')
    enter()
    expect(create).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('the options behind the disclosure', () => {
  it('are closed until asked for', () => {
    render(<EventMarker onClose={vi.fn()} />)
    const toggle = screen.getByRole('button', { name: 'marker.options' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('mark-line-options')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  // 2026-11-12 ruling 5: a new mark takes a title and notes, and may take a
  // screenshot. Ruling 3 keeps the address. Severity and category are not
  // offered; what an old mark recorded is still read, elsewhere.
  it('hold notes, the address and the screenshot choice, and nothing else', () => {
    render(<EventMarker onClose={vi.fn()} />)
    openOptions()
    expect(screen.getByRole('button', { name: 'marker.options' }).getAttribute('aria-expanded')).toBe('true')
    const options = screen.getByTestId('mark-line-options')
    expect(screen.getByRole('textbox', { name: 'marker.field.notes' }).tagName).toBe('TEXTAREA')
    expect(screen.getByRole('textbox', { name: 'marker.fieldUrl' })).toBeTruthy()
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    expect(options.querySelectorAll('input, textarea, select, button')).toHaveLength(3)
    expect(screen.queryByRole('group', { name: 'marker.field.severity' })).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('never opened, a save writes the title alone: no severity, category or address chosen for the operator, no screenshot', async () => {
    ;(window.redlog.cdp.getTab as ReturnType<typeof vi.fn>).mockResolvedValue({ url: 'http://10.10.10.5/login' })
    render(<EventMarker onClose={vi.fn()} />)
    type('plain')
    enter()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0]).toEqual({ title: 'plain', notes: '' })
    expect(window.redlog.cdp.getTab).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
  })

  it('offers the page\'s address when the options open, where it is seen, and keeps what the operator typed first', async () => {
    ;(window.redlog.cdp.getTab as ReturnType<typeof vi.fn>).mockResolvedValue({ url: 'http://10.10.10.5/login' })
    render(<EventMarker onClose={vi.fn()} />)
    openOptions()
    const url = (): HTMLInputElement => screen.getByRole('textbox', { name: 'marker.fieldUrl' }) as HTMLInputElement
    await waitFor(() => expect(url().value).toBe('http://10.10.10.5/login'))
    type('login page')
    enter()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0]).toMatchObject({ title: 'login page', url: 'http://10.10.10.5/login' })
  })

  it('an offered address the operator closed the options on is not written', async () => {
    ;(window.redlog.cdp.getTab as ReturnType<typeof vi.fn>).mockResolvedValue({ url: 'http://10.10.10.5/login' })
    render(<EventMarker onClose={vi.fn()} />)
    openOptions()
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'marker.fieldUrl' }) as HTMLInputElement).value).toBe('http://10.10.10.5/login'))
    openOptions()
    expect(screen.queryByTestId('mark-line-options')).toBeNull()
    type('not about that page')
    enter()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0]).not.toHaveProperty('url')
  })

  it('carry what was entered into the save, and the screenshot is cited to the new marker', async () => {
    render(<EventMarker onClose={vi.fn()} />)
    openOptions()
    fireEvent.change(screen.getByRole('textbox', { name: 'marker.fieldUrl' }), { target: { value: ' http://10.10.10.5/x ' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'marker.field.notes' }), { target: { value: 'cron entry\nsecond line' } })
    fireEvent.click(screen.getByRole('checkbox'))
    type('foothold')
    enter()
    await waitFor(() => expect(capture).toHaveBeenCalled())
    expect(create.mock.calls[0][0]).toEqual({ title: 'foothold', url: 'http://10.10.10.5/x', notes: 'cron entry\nsecond line' })
    expect(capture.mock.calls[0][0]).toBe('m1')
  })

  it('opens with its options shown when the kept draft has notes: what a save writes is on screen', () => {
    render(<EventMarker onClose={vi.fn()} draft={{ title: 't', notes: 'kept note' }} />)
    expect((screen.getByRole('textbox', { name: 'marker.field.notes' }) as HTMLTextAreaElement).value).toBe('kept note')
  })
})
