// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CommandEndDetail, AgentTurnDetail } from '../src/renderer/src/components/TimelineEventDetails'
import { HttpDetail } from '../src/renderer/src/components/HttpDetail'
import { ActivityReader } from '../src/renderer/src/components/ActivityReader'
import { contentState, type ContentDescriptor, type ContentField, type ContentState } from '../src/core/content-contract'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
afterEach(cleanup)

const cases: Array<[ContentState, Partial<ContentDescriptor>, string | null]> = [
  ['available', {}, null],
  ['empty', { bytes: 0 }, 'content.empty'],
  ['not-captured', { status: 'not-captured', ref: null }, 'content.status.not-captured'],
  ['unreadable', { status: 'missing', ref: null }, 'content.status.missing'],
  ['truncated', { capture: 'partial', bytes: 0 }, 'content.partial']
]

function mount(kind: 'shell' | 'http' | 'ai' | 'ai-timeline', descriptor: ContentDescriptor): void {
  const field: ContentField = kind === 'shell' ? 'stdout' : kind === 'http' ? 'response_body' : 'full'
  descriptor = { ...descriptor, field, ref: descriptor.ref && { ...descriptor.ref, field } }
  const event = { id: 'e', timestamp: 1, engagementId: 'p', sessionId: 's', operatorId: 'op', targetId: null,
    agentType: kind === 'http' ? 'scanner' : kind.startsWith('ai') ? 'agent' : 'shell', data: { subtype: kind.startsWith('ai') ? 'assistant_message' : 'command_end' } }
  ;(window as any).redlog = {
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [descriptor] }),
      read: vi.fn().mockResolvedValue({ ok: true, value: { offset: 0, end: descriptor.bytes, total: descriptor.bytes,
        text: descriptor.bytes ? 'saved' : '', format: 'utf8', hasMore: false, nextCursor: null } }) },
    events: { activityMembers: vi.fn().mockResolvedValue({ items: [{ event, matched: true }], hasMore: false, sourceCount: 1, matchedCount: 1 }) }
  }
  const reader = { mode: 'inline' as const, setMode: vi.fn() }
  // A confirmed empty run: zero saved bytes alone no longer reads as "nothing
  // produced" for a command (report 10, A.4 #1).
  if (kind === 'shell') render(<CommandEndDetail projectId="p" eventId="e" data={{ subtype: 'command_end', stdout: '', completeness: 'complete', output_disposition: 'captured' }} reader={reader} />)
  else if (kind === 'http') render(<HttpDetail projectId="p" eventId="e" data={{ subtype: 'http_response', status: 206 }} reader={reader} />)
  else if (kind === 'ai-timeline') render(<AgentTurnDetail projectId="p" eventId="e" data={{ subtype: 'assistant_message' }} reader={reader} />)
  else render(<ActivityReader items={[{ id: 'e', kind: 'message', provider: 'test-provider', firstAt: 1, anchor: event,
    matchedCount: 1, sourceCount: 1, contextCount: 0 } as any]} index={0} request={{ projectId: 'p' } as any}
    snapshot={{} as any} active filtering={false} hasMore={false} loading={false} onStep={vi.fn()} onClose={vi.fn()} />)
}

describe('one saved-content contract across Shell, HTTP and AI Readers (#591)', () => {
  it.each(cases)('%s has the same conclusion in every Reader', async (state, overrides, message) => {
    const descriptor: ContentDescriptor = { field: 'stdout', status: 'available', bytes: 5, format: 'utf8', capture: 'unknown',
      ref: { projectId: 'p', eventId: 'e', field: 'stdout', version: 'v' }, ...overrides }
    expect(contentState(descriptor)).toBe(state)
    for (const kind of ['shell', 'http', 'ai', 'ai-timeline'] as const) {
      mount(kind, descriptor)
      await waitFor(() => expect(document.querySelector(`[data-content-state="${state}"]`)).toBeTruthy())
      if (message) expect(await screen.findByText(message)).toBeTruthy()
      if (state === 'available') expect(await screen.findByText('saved', { selector: 'pre' })).toBeTruthy()
      if (kind === 'http') expect(screen.getByText('206')).toBeTruthy()
      cleanup()
    }
  })
})

it('hides empty or uncaptured stderr but preserves a saved stderr failure', async () => {
  const { EventContentReader } = await import('../src/renderer/src/components/EventContentReader')
  for (const status of ['available', 'not-captured', 'missing'] as const) {
    const stdout: ContentDescriptor = { field: 'stdout', status: 'available', bytes: 5, format: 'utf8', capture: 'unknown', ref: { projectId: 'p', eventId: 'e', field: 'stdout', version: 'v' } }
    ;(window as any).redlog = { content: {
      list: vi.fn().mockResolvedValue({ ok: true, value: [stdout, { ...stdout, field: 'stderr', bytes: 0, status, ref: null }] }),
      read: vi.fn().mockResolvedValue({ ok: true, value: { offset: 0, end: 5, total: 5, text: 'saved', hasMore: false } })
    } }
    render(<EventContentReader projectId="p" eventId="e" />)
    await screen.findByRole('combobox')
    expect(screen.queryByRole('option', { name: 'content.field.stderr' }) !== null).toBe(status === 'missing')
    cleanup()
  }
})

it('shows the saved chunks in a streamed command reader', async () => {
  const { EventContentReader } = await import('../src/renderer/src/components/EventContentReader')
  const { commandOutputState } = await import('../src/core/content-contract')
  const commandData = { subtype: 'command_end', command_id: 'c', output_streamed: true, completeness: 'partial' }
  ;(window as any).redlog = {
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [{ field: 'stdout', status: 'not-captured', ref: null }] }) },
    events: { onNewBatch: () => () => {}, commandOutput: vi.fn().mockResolvedValue({ items: [
      { data: { stdout: 'first saved chunk', seq: 1 } },
      { data: { stdout: 'next saved chunk', seq: 3 } },
      { data: { seq: 4, final: true, dropped_bytes: 20 } }
    ], hasMore: false }) }
  }
  render(<EventContentReader projectId="p" eventId="e" {...{ commandData }} />)
  expect(await screen.findByText(/first saved chunk.*next saved chunk/s)).toBeTruthy()
  expect(commandOutputState(commandData)).toBe('saved')
  expect(screen.queryByText('content.status.not-captured')).toBeNull()
})

// A tool result in the Timeline's AI detail is the agent's own report; the
// Reader's field picker says so (content.field.output_agent), not "output".
it('labels the saved output of an AI tool result in the Timeline as the agent\'s report', async () => {
  ;(window as any).redlog = {
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [{ field: 'output', status: 'available', bytes: 4, format: 'utf8', capture: 'unknown',
      ref: { projectId: 'p', eventId: 'e', field: 'output', version: 'v' } }] }),
      read: vi.fn().mockResolvedValue({ ok: true, value: { offset: 0, end: 4, total: 4, text: 'done', format: 'utf8', hasMore: false, nextCursor: null } }) },
    events: {}
  }
  render(<AgentTurnDetail projectId="p" eventId="e" data={{ subtype: 'tool_result' }} reader={{ mode: 'inline', setMode: vi.fn() }} />)
  const picker = await screen.findByRole('combobox')
  expect(picker.textContent).toContain('content.field.output_agent')
})

// The anchor stores no agent type, so a marked fragment finds out at render time
// from the anchored event. A failed lookup must not stop the evidence opening.
it('labels a marked fragment as the agent\'s report only when its event is an agent\'s', async () => {
  const { ContentAnchorView } = await import('../src/renderer/src/components/ContentAnchorView')
  const anchor = { v: 1, coordinate: 'utf8-bytes', sha256: 'h', start: 0, end: 4,
    ref: { projectId: 'p', eventId: 'e', field: 'output', version: 'v' } } as any
  const field = { field: 'output', status: 'available', bytes: 4, format: 'utf8', capture: 'unknown', ref: anchor.ref }
  const lookups: Array<[string, () => Promise<unknown>]> = [
    ['agent', async () => [{ id: 'e', agentType: 'agent' }]],
    ['shell', async () => [{ id: 'e', agentType: 'shell' }]],
    ['none', async () => []],
    ['rejects', async () => { throw new Error('offline') }]
  ]
  for (const [name, getById] of lookups) {
    ;(window as any).redlog = {
      content: { resolveAnchor: vi.fn().mockResolvedValue({ ok: true, value: { text: 'done' } }),
        list: vi.fn().mockResolvedValue({ ok: true, value: [field] }),
        read: vi.fn().mockResolvedValue({ ok: true, value: { offset: 0, end: 4, total: 4, text: 'done', format: 'utf8', hasMore: false, nextCursor: null } }) },
      events: { getById: vi.fn(getById) }
    }
    render(<ContentAnchorView anchor={anchor} />)
    fireEvent.click(screen.getByText('content.openFragment'))
    const picker = await screen.findByRole('combobox')
    expect(picker.textContent, name).toBe(name === 'agent' ? 'content.field.output_agent' : 'content.field.output')
    expect((window as any).redlog.events.getById).toHaveBeenCalledWith(['e'])
    cleanup()
  }
})
