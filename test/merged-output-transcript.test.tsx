// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import TranscriptView from '../src/renderer/src/components/TranscriptView'

// The transcript joins a command's streams into one block. A row marked as one
// merged terminal stream says so in its meta line; an unmarked row does not (#849).

vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({ filter: { targetId: null, agentType: null, timeRange: null, inScopeOnly: false } }),
  toEventFilter: () => ({})
}))
vi.mock('../src/renderer/src/i18n/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))

const emptyPage = { items: [], hasMore: false, nextCursor: null }
const end = (data: Record<string, unknown>) => ({
  id: 'end-1', timestamp: 1, operatorId: 'op', agentType: 'shell', targetId: null,
  data: { subtype: 'command_end', command: 'echo a; echo b >&2', exit_code: 0, ...data }
})
function install(event: ReturnType<typeof end>): void {
  const queryPage = vi.fn().mockImplementation((opts: { agentType: string }) =>
    Promise.resolve(opts.agentType === 'shell' ? { items: [event], hasMore: false, nextCursor: null } : emptyPage))
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { queryPage, commandOutput: vi.fn().mockResolvedValue({ items: [], hasMore: false }), onNewBatch: () => () => {} },
    operators: { list: vi.fn().mockResolvedValue([{ id: 'op', name: 'Operator' }]) },
    clipboard: { writeText: vi.fn(), readText: vi.fn().mockResolvedValue('') }
  }
}
afterEach(cleanup)

describe('Transcript merged terminal stream', () => {
  it('a marked row shows its output and names it as merged in the meta line', async () => {
    install(end({ stdout: 'a\nb\n', stdout_stderr: 'merged' }))
    render(<TranscriptView />)
    await screen.findByText('$ echo a; echo b >&2')
    expect((await screen.findByTestId('transcript-meta')).textContent).toContain('transcript.metaPtyMerged')
    expect(document.body.textContent).toContain('a')
  })
  it('an unmarked row with both streams has no merged label', async () => {
    install(end({ stdout: 'a\n', stderr: 'b\n' }))
    render(<TranscriptView />)
    await screen.findByText('$ echo a; echo b >&2')
    expect((await screen.findByTestId('transcript-meta')).textContent).not.toContain('transcript.metaPtyMerged')
  })
})
