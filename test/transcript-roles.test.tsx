// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import TranscriptView from '../src/renderer/src/components/TranscriptView'

// #15: the AI reading says who said what. A prompt, a reply and the model's
// thinking are each labelled; thinking stays folded until asked for; a tool
// call reads as the command or file it acted on.

vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({ filter: { targetId: null, agentType: null, timeRange: null, inScopeOnly: false } }),
  toEventFilter: () => ({})
}))
vi.mock('../src/renderer/src/i18n/I18nContext', () => ({
  useI18n: () => ({ t: (key: string, v?: Record<string, unknown>) => (v?.n !== undefined ? `${key}:${v.n}` : key) })
}))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))

const empty = { items: [], hasMore: false, nextCursor: null }
const agent = (id: string, ts: number, data: Record<string, unknown>) => ({
  id, timestamp: ts, engagementId: 'project', sessionId: 'binding', operatorId: 'op', agentType: 'agent', targetId: null,
  data: { agent: 'claude-code', session_id: 'S1', ...data }
})
const clipboardWrite = vi.fn().mockResolvedValue(true)

function install(items: unknown[]): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: {
      queryPage: vi.fn().mockImplementation((req: { agentType: string }) => Promise.resolve(req.agentType === 'agent' ? { ...empty, items } : empty)),
      runQuery: vi.fn().mockResolvedValue(empty),
      toolCounterparts: vi.fn().mockResolvedValue([]), onNewBatch: () => () => {}
    },
    operators: { list: vi.fn().mockResolvedValue([]) },
    clipboard: { writeText: clipboardWrite, readText: vi.fn().mockResolvedValue('') }
  }
}

const conversation = [
  agent('u1', 1, { subtype: 'user_message', full: 'enumerate the host' }),
  agent('th1', 2, { subtype: 'thinking', full: 'PRIVATE_REASONING about which scan to run' }),
  agent('c1', 3, { subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'T1', tool_input: { command: 'nmap -sV 10.0.0.5', description: 'Scan the host' } }),
  agent('r1', 4, { subtype: 'tool_result', tool_use_id: 'T1', output: '22/tcp open ssh' }),
  agent('a1', 5, { subtype: 'assistant_message', full: 'SSH is open.', model: 'claude-opus' })
]

const row = (id: string): HTMLElement => document.querySelector(`[data-block-id="${id}"]`) as HTMLElement

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('Transcript: who said what (#15)', () => {
  it('labels the prompt, the reply and the thinking, each with the agent beside it', async () => {
    install(conversation)
    render(<TranscriptView reading="ai" />)
    await screen.findByText('enumerate the host')
    // Thinking is a row of its own only in the full transcript (the default hides it).
    fireEvent.click(screen.getByTestId('transcript-mode-full'))
    expect(within(row('u1')).getByTestId('transcript-label').textContent).toBe('timeline.detail.agentUser')
    expect(within(row('a1')).getByTestId('transcript-label').textContent).toBe('timeline.detail.agentAssistant')
    expect(within(row('th1')).getByTestId('transcript-label').textContent).toBe('timeline.detail.agentThinking')
    expect(within(row('u1')).getByText('claude-code')).not.toBeNull()
    expect(row('u1').dataset.turn).toBe('user')
    expect(row('a1').dataset.turn).toBe('assistant')
    // No speaker is folded into the actor with a separator any more.
    expect(document.body.textContent).not.toContain('claude-code · ')
  })

  it('keeps thinking folded in the AI reading, says how long it is, and opens it on request', async () => {
    install(conversation)
    render(<TranscriptView reading="ai" />)
    await screen.findByText('SSH is open.')
    fireEvent.click(screen.getByTestId('transcript-mode-full'))
    expect(screen.queryByText(/PRIVATE_REASONING/)).toBeNull()
    const thinking = row('th1')
    expect(within(thinking).getByTestId('transcript-meta').textContent).toBe(`transcript.chars:${'PRIVATE_REASONING about which scan to run'.length}`)
    const toggle = within(thinking).getByRole('button', { name: 'transcript.thinkingShow' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(within(thinking).getByText(/PRIVATE_REASONING/)).not.toBeNull()
    expect(within(thinking).getByRole('button', { name: 'transcript.thinkingHide' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('reads a tool call as its command, with the other input fields labelled below', async () => {
    install(conversation)
    render(<TranscriptView reading="ai" />)
    await screen.findByText('$ nmap -sV 10.0.0.5')
    const call = row('c1')
    expect(within(call).getByTestId('transcript-label').textContent).toBe('Bash')
    expect(call.textContent).not.toContain('"command"')
    const fields = within(call).getByTestId('transcript-tool-fields')
    expect(within(fields).getByText('description')).not.toBeNull()
    expect(within(fields).getByText('Scan the host')).not.toBeNull()
    expect(within(call).getByText('22/tcp open ssh')).not.toBeNull()
  })

  it('shows the input fields only once a collapsed tool call is opened', async () => {
    install(conversation)
    render(<TranscriptView />)
    await screen.findByText('$ nmap -sV 10.0.0.5')
    const call = row('c1')
    expect(within(call).queryByTestId('transcript-tool-fields')).toBeNull()
    fireEvent.click(within(call).getByTestId('transcript-toggle'))
    expect(within(call).getByTestId('transcript-tool-fields')).not.toBeNull()
  })

  it('copies a tool call with its speaker and every input field', async () => {
    install(conversation)
    render(<TranscriptView reading="ai" />)
    await screen.findByText('$ nmap -sV 10.0.0.5')
    fireEvent.click(within(row('c1')).getByTestId('transcript-copy-step'))
    await vi.waitFor(() => expect(clipboardWrite).toHaveBeenCalled())
    const md = String(clipboardWrite.mock.calls[0][0])
    expect(md).toContain('claude-code Bash')
    expect(md).toContain('$ nmap -sV 10.0.0.5\ndescription: Scan the host')
  })
})
