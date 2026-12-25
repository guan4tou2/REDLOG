// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import TranscriptView from '../src/renderer/src/components/TranscriptView'

// #15: the AI reading's filters. A target filter, by the host each tool call
// aims at (read in the main process with the tailer's extractor) and by the
// targets of the captured rows that name it; and "Verified only". Both narrow
// the rows loaded here, and say so. Also: one evidence line per command run,
// live batches gathered before a re-read, and a bounded number of rows drawn.

vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({ filter: { targetId: null, agentType: null, timeRange: null, inScopeOnly: false }, clearAll: () => undefined }),
  toEventFilter: () => ({})
}))
vi.mock('../src/renderer/src/i18n/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))

const empty = { items: [], hasMore: false, nextCursor: null }
const S = '0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'
type Row = { id: string; timestamp: number; engagementId: string; sessionId: string; operatorId: string; agentType: string; targetId: string | null; data: Record<string, unknown> }
const ev = (id: string, ts: number, data: Record<string, unknown>): Row => ({
  id, timestamp: ts, engagementId: 'project', sessionId: 'binding', operatorId: 'op', agentType: 'agent', targetId: null, data: { agent: 'claude-code', session_id: S, ...data }
})
const call = (id: string, ts: number, command: string): Row => ev(id, ts, { subtype: 'tool_call', tool_name: 'Bash', tool_use_id: `toolu_${id}`, tool_input: { command } })
const rows = [
  ev('u1', 1, { subtype: 'user_message', full: 'scan both' }),
  call('c1', 2, 'redlog-run nmap 10.0.0.5'),
  call('c2', 3, 'curl -s http://evil.example.net/'),
  call('c3', 4, 'ls -la')
]
// One run of c1's command: its start and its end, the same command_id.
const evidence = [
  { toolUseId: 'toolu_c1', eventId: 'start1', timestamp: 5, agentType: 'shell', subtype: 'command_start', command: 'nmap 10.0.0.5', commandId: 'run1', target: '10.0.0.5' },
  { toolUseId: 'toolu_c1', eventId: 'end1', timestamp: 6, agentType: 'shell', subtype: 'command_end', command: 'nmap 10.0.0.5', commandId: 'run1', target: '10.0.0.5' }
]
const targets = [{ eventId: 'c1', target: '10.0.0.5' }, { eventId: 'c2', target: 'evil.example.net' }]

let listener: (() => void) | null = null
function install(opts: { rows?: Row[]; targets?: () => Promise<unknown> } = {}): { queryPage: ReturnType<typeof vi.fn>; toolTargets: ReturnType<typeof vi.fn> } {
  const source = opts.rows ?? rows
  const queryPage = vi.fn().mockImplementation((req: { agentType: string }) => Promise.resolve({ ...empty, items: source.filter((r) => r.agentType === req.agentType) }))
  const toolTargets = vi.fn(opts.targets ?? (() => Promise.resolve(targets)))
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: {
      queryPage, runQuery: vi.fn().mockResolvedValue(empty),
      toolCounterparts: vi.fn().mockResolvedValue([]),
      toolCauseEvidence: vi.fn().mockResolvedValue(evidence), toolTargets,
      onNewBatch: (cb: () => void) => { listener = cb; return () => { listener = null } }
    },
    operators: { list: vi.fn().mockResolvedValue([]) },
    clipboard: { writeText: vi.fn(), readText: vi.fn().mockResolvedValue('') }
  }
  return { queryPage, toolTargets }
}
const shownIds = (): string[] => [...document.querySelectorAll<HTMLElement>('[data-block-id]')].map((el) => el.dataset.blockId ?? '')
const select = (): HTMLSelectElement => screen.getByTestId('transcript-target-filter') as HTMLSelectElement

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers() })

describe('the AI reading\'s filters (#15)', () => {
  it('shows one evidence line per command run: its last row', async () => {
    install()
    const onOpen = vi.fn()
    render(<TranscriptView reading="ai" onOpenInTimeline={onOpen} />)
    const list = await screen.findByTestId('transcript-evidence')
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    fireEvent.click(within(list).getByRole('button', { name: 'transcript.openInTimeline' }))
    expect(onOpen).toHaveBeenCalledWith('end1', 6)
  })

  it('offers the targets the loaded calls name, and narrows to one', async () => {
    const { toolTargets } = install()
    render(<TranscriptView reading="ai" />)
    await waitFor(() => expect([...select().options].map((o) => o.value)).toEqual(['', '10.0.0.5', 'evil.example.net']))
    expect(toolTargets).toHaveBeenCalledWith(['c1', 'c2', 'c3'])
    fireEvent.change(select(), { target: { value: 'evil.example.net' } })
    await waitFor(() => expect(shownIds()).toEqual(['c2']))
    expect(screen.getByTestId('transcript-filter-local').textContent).toBe('transcript.filters.applied')
    fireEvent.change(select(), { target: { value: '' } })
    await waitFor(() => expect(shownIds()).toContain('c3'))
  })

  it('narrows to the verified calls, and says when nothing is left', async () => {
    install()
    render(<TranscriptView reading="ai" />)
    await waitFor(() => expect(document.querySelector('[data-block-id="c1"] [data-provenance="verified"]')).not.toBeNull())
    const toggle = screen.getByTestId('transcript-verified-only')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(shownIds()).toEqual(['c1']))
    // Verified, aimed at a host no verified call names: nothing left, and a way back.
    fireEvent.change(select(), { target: { value: 'evil.example.net' } })
    const none = await screen.findByTestId('transcript-empty-filtered')
    fireEvent.click(within(none).getByTestId('transcript-clear-conditions'))
    await waitFor(() => expect(shownIds()).toContain('c3'))
    expect(screen.getByTestId('transcript-verified-only').getAttribute('aria-pressed')).toBe('false')
    expect(select().value).toBe('')
  })

  it('says when the loaded calls name no target, and when the lookup fails keeps the captured rows\' targets', async () => {
    install({ rows: [rows[0], rows[3]], targets: () => Promise.reject(new Error('down')) })
    render(<TranscriptView reading="ai" />)
    await screen.findByText('scan both')
    expect(select().disabled).toBe(true)
    expect(select().options[0].textContent).toBe('transcript.filters.noTargets')
  })

  it('is not offered in the input and output reading', async () => {
    const { toolTargets } = install()
    render(<TranscriptView reading="io" />)
    await screen.findByTestId('transcript-body')
    expect(screen.queryByTestId('transcript-filters')).toBeNull()
    expect(toolTargets).not.toHaveBeenCalled()
  })
})

describe('the AI reading under a live session (#15)', () => {
  it('gathers batches that arrive together into one re-read', async () => {
    const { queryPage } = install()
    render(<TranscriptView reading="ai" />)
    await screen.findByText('scan both')
    const before = queryPage.mock.calls.length
    act(() => { for (let i = 0; i < 10; i++) listener?.() })
    expect(queryPage.mock.calls.length).toBe(before)
    await waitFor(() => expect(queryPage.mock.calls.length).toBeGreaterThan(before))
    // One bucket in the AI reading: one re-read for the ten batches.
    expect(queryPage.mock.calls.length).toBe(before + 1)
  })

  it('draws a bounded number of entries, newest first, and the rest on request', async () => {
    const many = Array.from({ length: 450 }, (_, i) => ev(`m${i}`, 10 + i, { subtype: 'assistant_message', full: `step ${i}` }))
    install({ rows: many })
    render(<TranscriptView reading="ai" />)
    await screen.findByText('step 449')
    expect(screen.queryByText('step 249')).toBeNull()
    const more = screen.getByTestId('transcript-render-more')
    fireEvent.click(more)
    await screen.findByText('step 50')
    fireEvent.click(screen.getByTestId('transcript-render-more'))
    await screen.findByText('step 0')
    expect(screen.queryByTestId('transcript-render-more')).toBeNull()
  })
})
