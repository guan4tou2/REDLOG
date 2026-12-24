// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import TranscriptView from '../src/renderer/src/components/TranscriptView'

// #15: the AI reading's view switch (hide thinking / commands only / full),
// remembered per project, and its turn, session and subagent groups.
// Synthetic rows through a mocked bridge.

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

function install(items: unknown[], projectId: string | null = 'P1'): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: {
      queryPage: vi.fn().mockImplementation((req: { agentType: string }) => Promise.resolve(req.agentType === 'agent' ? { ...empty, items } : empty)),
      runQuery: vi.fn().mockResolvedValue(empty),
      toolCounterparts: vi.fn().mockResolvedValue([]), onNewBatch: () => () => {}
    },
    operators: { list: vi.fn().mockResolvedValue([]) },
    project: { active: vi.fn().mockResolvedValue(projectId ? { id: projectId } : null) },
    clipboard: { writeText: vi.fn(), readText: vi.fn().mockResolvedValue('') }
  }
}

const conversation = [
  agent('u1', 1, { subtype: 'user_message', full: 'enumerate the host' }),
  agent('th1', 2, { subtype: 'thinking', full: 'PRIVATE_REASONING' }),
  agent('c1', 3, { subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'T1', tool_input: { command: 'nmap -sV 10.0.0.5' } }),
  agent('r1', 4, { subtype: 'tool_result', tool_use_id: 'T1', output: '22/tcp open ssh' }),
  agent('a1', 5, { subtype: 'assistant_message', full: 'SSH is open.' })
]

const row = (id: string): HTMLElement | null => document.querySelector(`[data-block-id="${id}"]`)
const pressed = (m: string): string | null => screen.getByTestId(`transcript-mode-${m}`).getAttribute('aria-pressed')
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => { localStorage.clear() })
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('Transcript view switch (#15)', () => {
  it('hides thinking by default, shows only commands and output in the commands mode, and everything in full', async () => {
    install(conversation)
    render(<TranscriptView reading="ai" />)
    await screen.findByText('SSH is open.')
    expect(pressed('conversation')).toBe('true')
    expect(row('th1')).toBeNull()
    expect(row('u1')).not.toBeNull()

    fireEvent.click(screen.getByTestId('transcript-mode-commands'))
    expect(pressed('commands')).toBe('true')
    expect(row('u1')).toBeNull()
    expect(row('a1')).toBeNull()
    expect(row('th1')).toBeNull()
    expect(within(row('c1')!).getByText('22/tcp open ssh')).not.toBeNull()
    expect(screen.queryByTestId('transcript-turn')).toBeNull()

    fireEvent.click(screen.getByTestId('transcript-mode-full'))
    expect(row('th1')).not.toBeNull()
    expect(row('u1')).not.toBeNull()
  })

  it('remembers the choice per project', async () => {
    install(conversation, 'P1')
    const first = render(<TranscriptView reading="ai" />)
    await screen.findByText('SSH is open.')
    await flush()
    fireEvent.click(screen.getByTestId('transcript-mode-commands'))
    first.unmount()

    install(conversation, 'P1')
    render(<TranscriptView reading="ai" />)
    await screen.findByText('$ nmap -sV 10.0.0.5')
    await vi.waitFor(() => expect(pressed('commands')).toBe('true'))
    cleanup()

    install(conversation, 'P2')
    render(<TranscriptView reading="ai" />)
    await screen.findByText('SSH is open.')
    await flush()
    expect(pressed('conversation')).toBe('true')
  })

  it('keeps a choice made before the project is known', async () => {
    install(conversation, 'P1')
    let answer: (v: { id: string }) => void = () => {}
    ;(window as unknown as { redlog: { project: { active: unknown } } }).redlog.project.active = vi.fn(() => new Promise((r) => { answer = r }))
    render(<TranscriptView reading="ai" />)
    await screen.findByText('SSH is open.')
    fireEvent.click(screen.getByTestId('transcript-mode-full'))
    answer({ id: 'P1' })
    await flush()
    expect(pressed('full')).toBe('true')
    expect(localStorage.getItem('redlog-transcript-mode:P1')).toBe('full')
  })

  it('says the view leaves rows out, rather than that there is no transcript', async () => {
    install([agent('u1', 1, { subtype: 'user_message', full: 'just a question' })])
    render(<TranscriptView reading="ai" />)
    await screen.findByText('just a question')
    fireEvent.click(screen.getByTestId('transcript-mode-commands'))
    const note = screen.getByTestId('transcript-empty-mode')
    expect(note.textContent).toContain('transcript.mode.empty')
    expect(screen.queryByText('transcript.empty')).toBeNull()
    fireEvent.click(within(note).getByRole('button', { name: 'transcript.mode.full' }))
    expect(pressed('full')).toBe('true')
    expect(row('u1')).not.toBeNull()
  })

  it('has no switch in the I/O reading', async () => {
    install([])
    render(<TranscriptView reading="io" />)
    await screen.findByText('transcript.empty')
    expect(screen.queryByTestId('transcript-mode')).toBeNull()
  })
})

describe('Transcript turn, session and subagent groups (#15)', () => {
  it('folds a turn as one unit and shows its prompt line while folded', async () => {
    install(conversation)
    render(<TranscriptView reading="ai" />)
    await screen.findByText('SSH is open.')
    const turn = screen.getByTestId('transcript-turn')
    const toggle = within(turn).getByTestId('transcript-turn-toggle')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toContain('transcript.turnSteps:2')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(row('u1')).toBeNull()
    expect(row('c1')).toBeNull()
    expect(toggle.textContent).toContain('enumerate the host')
    fireEvent.click(toggle)
    expect(row('a1')).not.toBeNull()
  })

  it('groups two sessions apart and nests a subagent under the session its rows name', async () => {
    install([
      agent('au', 1, { subtype: 'user_message', session_id: 'alpha', full: 'alpha prompt' }),
      agent('bu', 2, { subtype: 'user_message', session_id: 'beta', full: 'beta prompt' }),
      agent('su', 3, { subtype: 'user_message', session_id: 'alpha', is_sidechain: true, full: 'subagent prompt' }),
      agent('sr', 4, { subtype: 'assistant_message', session_id: 'alpha', is_sidechain: true, full: 'subagent reply' }),
      agent('xr', 5, { subtype: 'assistant_message', session_id: 'agent-77', is_sidechain: true, full: 'orphan subagent reply' })
    ])
    render(<TranscriptView reading="ai" />)
    await screen.findByText('beta prompt')
    const sessions = screen.getAllByTestId('transcript-session')
    const alpha = sessions.find((s) => s.dataset.sessionId === 'alpha' && !s.dataset.subagent)!
    const nested = within(alpha).getAllByTestId('transcript-session')
    expect(nested).toHaveLength(1)
    expect(nested[0].dataset.subagent).toBe('true')
    expect(within(nested[0]).getByText('subagent reply')).not.toBeNull()
    expect(within(nested[0]).getByText('transcript.subagent')).not.toBeNull()
    const beta = sessions.find((s) => s.dataset.sessionId === 'beta')!
    expect(within(beta).queryByText('subagent reply')).toBeNull()
    // No row names the parent of agent-77: it stands on its own.
    const orphan = sessions.find((s) => s.dataset.sessionId === 'agent-77')!
    expect(orphan.parentElement?.closest('[data-testid="transcript-session"]')).toBeNull()
  })

  // The rows the Claude Code tailer stores for a subagent file and for the
  // Agent call that started it (#15 capture).
  const spawnRows = (link: Record<string, unknown>) => [
    agent('u1', 1, { subtype: 'user_message', full: 'review the login form' }),
    agent('c1', 2, { subtype: 'tool_call', tool_name: 'Agent', tool_use_id: 'toolu_spawn', tool_input: { description: 'Check login' } }),
    agent('r1', 3, { subtype: 'tool_result', tool_use_id: 'toolu_spawn', output: 'Async agent launched.', ...('spawned' in link ? { spawned_agent_id: link.spawned } : {}) }),
    agent('su', 4, { subtype: 'user_message', session_id: 'agent-a1', is_sidechain: true, agent_id: 'a1', full: 'subagent prompt', ...(link.row as object) }),
    agent('sr', 5, { subtype: 'assistant_message', session_id: 'agent-a1', is_sidechain: true, agent_id: 'a1', full: 'subagent reply', ...(link.row as object) }),
    agent('a1', 6, { subtype: 'assistant_message', full: 'One issue found.' })
  ]

  it('nests a subagent under the tool call that started it, by parent_tool_use_id', async () => {
    install(spawnRows({ row: { parent_session_id: 'S1', parent_tool_use_id: 'toolu_spawn' } }))
    render(<TranscriptView reading="ai" />)
    await screen.findByText('subagent reply')
    const spawned = screen.getByTestId('transcript-spawned')
    expect(spawned.dataset.toolUseId).toBe('toolu_spawn')
    // The tool call's row comes first, the subagent right under it.
    expect(spawned.previousElementSibling?.getAttribute('data-block-id')).toBe('c1')
    const sub = within(spawned).getByTestId('transcript-session')
    expect(sub.dataset.subagent).toBe('true')
    expect(sub.dataset.sessionId).toBe('agent-a1')
    expect(sub.getAttribute('aria-label')).toContain('transcript.spawnedBy')
    expect(within(sub).getByText('subagent reply')).not.toBeNull()
    // It sits inside the parent's turn, before the reply that followed.
    const turn = spawned.closest('[data-testid="transcript-turn"]')!
    expect(within(turn as HTMLElement).getByText('One issue found.')).not.toBeNull()
    expect(spawned.compareDocumentPosition(row('a1')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("nests by the tool result's spawned_agent_id when the rows do not name the tool call", async () => {
    install(spawnRows({ spawned: 'a1', row: { parent_session_id: 'S1' } }))
    render(<TranscriptView reading="ai" />)
    await screen.findByText('subagent reply')
    expect(within(screen.getByTestId('transcript-spawned')).getByText('subagent reply')).not.toBeNull()
  })

  it('without a link, falls back to the parent session and nests under no tool call', async () => {
    install(spawnRows({ row: { parent_session_id: 'S1' } }))
    render(<TranscriptView reading="ai" />)
    await screen.findByText('subagent reply')
    expect(screen.queryByTestId('transcript-spawned')).toBeNull()
    const main = screen.getAllByTestId('transcript-session').find((s) => s.dataset.sessionId === 'S1')!
    expect(within(main).getByText('subagent reply')).not.toBeNull()
  })

  it('with no link at all, the subagent stands on its own as before', async () => {
    install(spawnRows({ row: {} }))
    render(<TranscriptView reading="ai" />)
    await screen.findByText('subagent reply')
    expect(screen.queryByTestId('transcript-spawned')).toBeNull()
    const sub = screen.getAllByTestId('transcript-session').find((s) => s.dataset.sessionId === 'agent-a1')!
    expect(sub.parentElement?.closest('[data-testid="transcript-session"]')).toBeNull()
  })
})
