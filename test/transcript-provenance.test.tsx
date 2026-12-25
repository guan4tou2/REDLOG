// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import TranscriptView from '../src/renderer/src/components/TranscriptView'

// #15: three provenance states, each an icon and a word (never colour alone,
// never an emoji). Operator: a captured row no AI tool call claims. Verified:
// an AI tool call some captured row names by its `agent_cause`, or that row
// itself. Reported only: an AI tool call nothing RedLog captured names. Until
// the lookup answers, and if it fails, an AI call carries no state at all.

vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({ filter: { targetId: null, agentType: null, timeRange: null, inScopeOnly: false } }),
  toEventFilter: () => ({})
}))
vi.mock('../src/renderer/src/i18n/I18nContext', () => ({
  useI18n: () => ({ t: (key: string, v?: Record<string, unknown>) => (v?.tool !== undefined ? `${key}:${v.tool}` : key) })
}))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))

const empty = { items: [], hasMore: false, nextCursor: null }
const S = '0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'
const ev = (agentType: string, id: string, ts: number, data: Record<string, unknown>) => ({
  id, timestamp: ts, engagementId: 'project', sessionId: 'binding', operatorId: 'op', agentType, targetId: null, data
})
const rows = [
  ev('agent', 'u1', 1, { agent: 'claude-code', session_id: S, subtype: 'user_message', full: 'scan it' }),
  ev('agent', 'c1', 2, { agent: 'claude-code', session_id: S, subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'toolu_V', tool_input: { command: 'redlog-run nmap 10.0.0.5' } }),
  ev('agent', 'r1', 3, { agent: 'claude-code', session_id: S, subtype: 'tool_result', tool_use_id: 'toolu_V', output: 'done' }),
  ev('agent', 'c2', 4, { agent: 'claude-code', session_id: S, subtype: 'tool_call', tool_name: 'Read', tool_use_id: 'toolu_R', tool_input: { file_path: '/etc/hosts' } }),
  ev('agent', 'x1', 5, { agent: 'codex', session_id: 'cx', subtype: 'codex_tool', tool: 'shell', tool_input: { command: 'id' }, output_preview: 'uid=0' }),
  ev('shell', 'sh1', 6, { subtype: 'command_end', command: 'nmap 10.0.0.5', exit_code: 0, stdout: 'open', agent_cause: { agent: 'claude-code', session_id: S, tool_use_id: 'toolu_V' } }),
  ev('shell', 'sh2', 7, { subtype: 'command_end', command: 'whoami', exit_code: 0, stdout: 'op' })
]
const evidence = [{ toolUseId: 'toolu_V', eventId: 'sh1', timestamp: 6, agentType: 'shell', subtype: 'command_end', command: 'nmap 10.0.0.5' }]

let listener: (() => void) | null = null
function install(lookup: () => Promise<unknown>, source: () => typeof rows = () => rows): ReturnType<typeof vi.fn> {
  const toolCauseEvidence = vi.fn(lookup)
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: {
      queryPage: vi.fn().mockImplementation((req: { agentType: string }) => Promise.resolve({ ...empty, items: source().filter((r) => r.agentType === req.agentType) })),
      runQuery: vi.fn().mockResolvedValue(empty),
      toolCounterparts: vi.fn().mockResolvedValue([]), toolCauseEvidence,
      onNewBatch: (cb: () => void) => { listener = cb; return () => { listener = null } }
    },
    operators: { list: vi.fn().mockResolvedValue([]) },
    clipboard: { writeText: vi.fn(), readText: vi.fn().mockResolvedValue('') }
  }
  return toolCauseEvidence
}
const row = (id: string): HTMLElement => document.querySelector(`[data-block-id="${id}"]`) as HTMLElement
const state = (id: string): string | null => within(row(id)).queryByTestId('transcript-provenance')?.getAttribute('data-provenance') ?? null

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('Transcript provenance (#15)', () => {
  it('labels each execution, with a word beside its icon', async () => {
    const lookup = install(() => Promise.resolve(evidence))
    const onOpen = vi.fn()
    render(<TranscriptView onOpenInTimeline={onOpen} />)
    await waitFor(() => expect(state('c1')).toBe('verified'))
    expect(lookup).toHaveBeenCalledWith([{ toolUseId: 'toolu_V', sessionIds: [S], ts: 2 }, { toolUseId: 'toolu_R', sessionIds: [S], ts: 4 }])
    expect(state('c2')).toBe('reported')
    expect(state('x1')).toBe('reported')
    expect(state('sh1')).toBe('verified')
    expect(state('sh2')).toBe('operator')
    // A conversation turn is not an execution.
    expect(state('u1')).toBeNull()
    for (const [id, word] of [['c1', 'transcript.provenance.verified'], ['c2', 'transcript.provenance.reported'], ['sh2', 'transcript.provenance.operator']]) {
      const mark = within(row(id)).getByTestId('transcript-provenance')
      expect(mark.textContent).toBe(word)
      expect(mark.querySelector('svg')).not.toBeNull()
    }
  })

  it('lists the captured rows under a verified call, each one opening on the Timeline', async () => {
    install(() => Promise.resolve(evidence))
    const onOpen = vi.fn()
    render(<TranscriptView onOpenInTimeline={onOpen} reading="ai" />)
    await waitFor(() => expect(state('c1')).toBe('verified'))
    const list = within(row('c1')).getByTestId('transcript-evidence')
    expect(list.textContent).toContain('$ nmap 10.0.0.5')
    fireEvent.click(within(list).getByRole('button', { name: 'transcript.openInTimeline' }))
    expect(onOpen).toHaveBeenCalledWith('sh1', 6)
  })

  it('says which tool call ran a captured command', async () => {
    install(() => Promise.resolve(evidence))
    render(<TranscriptView reading="io" />)
    await waitFor(() => expect(state('sh1')).toBe('verified'))
    // The io reading opens every row.
    expect(within(row('sh1')).getByTestId('transcript-caused-by').textContent).toBe('transcript.provenance.causedBy:toolu_V')
  })

  it('asks again when the command\'s row lands after its call, and keeps the old label meanwhile', async () => {
    let page = rows.filter((r) => r.id !== 'sh1')
    let answer: unknown[] = []
    const lookup = install(() => Promise.resolve(answer), () => page)
    render(<TranscriptView />)
    await waitFor(() => expect(state('c1')).toBe('reported'))
    const asked = lookup.mock.calls.length
    page = rows
    answer = evidence
    act(() => { listener?.() })
    await screen.findByText('$ nmap 10.0.0.5')
    // The previous answer stays on screen until the new one arrives: no blank label.
    expect(state('c1')).not.toBeNull()
    await waitFor(() => expect(state('c1')).toBe('verified'))
    expect(lookup.mock.calls.length).toBe(asked + 1)
  })

  it('gives an AI call no state while the lookup runs, or when it fails', async () => {
    let answer: (v: unknown) => void = () => undefined
    install(() => new Promise((r) => { answer = r }))
    render(<TranscriptView />)
    await screen.findByText('scan it')
    expect(state('c1')).toBeNull()
    expect(state('c2')).toBeNull()
    expect(state('sh2')).toBe('operator')
    answer([])
    await waitFor(() => expect(state('c1')).toBe('reported'))
    cleanup()
    install(() => Promise.reject(new Error('worker gone')))
    render(<TranscriptView />)
    await screen.findByText('scan it')
    await new Promise((r) => setTimeout(r, 20))
    expect(state('c1')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
