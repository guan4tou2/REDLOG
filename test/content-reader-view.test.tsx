// @vitest-environment jsdom
//
// A3: the content reader's display options. Matching lines only, line numbers
// and terminal colours change what is drawn, never what is stored; while one
// is on, a selection cannot be marked, because it no longer maps onto bytes.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EventContentReader } from '../src/renderer/src/components/EventContentReader'
import { parseAnsi, stripAnsi, viewLines, ansiClass } from '../src/renderer/src/lib/contentView'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k}:${JSON.stringify(v)}` : k }) }))
vi.mock('../src/renderer/src/components/CopyButton', () => ({ CopyButton: ({ text }: { text: string }) => <button data-testid="copy">{text}</button> }))
afterEach(cleanup)

const ESC = '\x1b'
const TEXT = `nmap 10.0.0.5\n22/tcp open ssh\n${ESC}[31m80/tcp open http${ESC}[0m\n443/tcp closed https\n`

function mount(text = TEXT, more = false): void {
  const ref = { projectId: 'p', eventId: 'e', field: 'stdout', version: 'v' }
  ;(window as any).redlog = { content: {
    list: vi.fn().mockResolvedValue({ ok: true, value: [{ field: 'stdout', status: 'available', ref, bytes: text.length, format: 'utf8', capture: 'unknown' }] }),
    read: vi.fn().mockResolvedValue({ ok: true, value: { offset: 0, end: text.length, total: more ? text.length * 2 : text.length, text, format: 'utf8', hasMore: more, nextCursor: more ? { version: 'v', offset: text.length } : null } }),
    find: vi.fn().mockResolvedValue({ ok: true, value: { match: null, hasMore: false, nextCursor: null } })
  } }
  render(<EventContentReader projectId="p" eventId="e" />)
}
const pre = (): HTMLElement => document.querySelector('pre') as HTMLElement
const lines = (): string[] => [...pre().querySelectorAll('[data-line]')].map((l) => (l as HTMLElement).textContent ?? '')

describe('contentView', () => {
  it('strips escapes and splits colour runs', () => {
    expect(stripAnsi(`${ESC}[1;32mok${ESC}[0m ${ESC}]0;title\x07done`)).toBe('ok done')
    const runs = parseAnsi(`a${ESC}[31mb${ESC}[1mc${ESC}[0md`)
    expect(runs).toEqual([{ text: 'a' }, { text: 'b', fg: 31 }, { text: 'c', fg: 31, bold: true }, { text: 'd' }])
    expect(ansiClass(runs[2])).toBe('text-redlog-danger font-semibold')
    // 256-colour codes are read past, not taken as a colour of their own.
    expect(parseAnsi(`${ESC}[38;5;196mx`)).toEqual([{ text: 'x' }])
  })
  it('numbers lines from the section start and greps them as drawn', () => {
    expect(viewLines('a\nb\n')).toEqual([{ n: 1, text: 'a' }, { n: 2, text: 'b' }])
    expect(viewLines('x\r\nopen\n', 'open')).toEqual([{ n: 2, text: 'open' }])
    expect(viewLines(`${ESC}[31mop${ESC}[0men`, 'open', true)).toHaveLength(1)
    expect(viewLines(`${ESC}[31mop${ESC}[0men`, 'open', false)).toHaveLength(0)
  })
})

describe('the reader', () => {
  it('starts on the stored text, with matching lines only waiting for a needle', async () => {
    mount()
    await waitFor(() => expect(pre().textContent).toContain('nmap'))
    expect(pre().querySelector('[data-line]')).toBeNull()
    expect((screen.getByTestId('content-view-grep') as HTMLButtonElement).disabled).toBe(true)
    for (const id of ['content-view-grep', 'content-view-numbers', 'content-view-ansi']) expect(screen.getByTestId(id).getAttribute('aria-pressed')).toBe('false')
  })

  it('shows only the lines that contain the needle, numbered where they were', async () => {
    mount()
    await waitFor(() => expect(pre().textContent).toContain('nmap'))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'open' } })
    fireEvent.click(screen.getByTestId('content-view-grep'))
    fireEvent.click(screen.getByTestId('content-view-numbers'))
    expect(lines()).toEqual(['222/tcp open ssh', `3${ESC}[31m80/tcp open http${ESC}[0m`])
    expect(pre().querySelectorAll('mark')).toHaveLength(2)
    expect(screen.getByTestId('content-view-note').textContent).toContain('content.view.grepCount:{"n":2}')
    expect(screen.getByTestId('content-view-note').textContent).toContain('content.view.noMark')
  })

  it('draws terminal colours without their escapes, and copies the stored bytes', async () => {
    mount()
    await waitFor(() => expect(pre().textContent).toContain('nmap'))
    fireEvent.click(screen.getByTestId('content-view-ansi'))
    expect(pre().textContent).not.toContain(ESC)
    expect(pre().querySelector('.text-redlog-danger')?.textContent).toBe('80/tcp open http')
    expect(screen.getByTestId('copy').textContent).toBe(TEXT)
  })

  it('says the lines are this section only when there is more', async () => {
    mount(TEXT, true)
    await waitFor(() => expect(pre().textContent).toContain('nmap'))
    fireEvent.click(screen.getByTestId('content-view-numbers'))
    expect(screen.getByTestId('content-view-note').textContent).toContain('content.view.sectionOnly')
  })
})
