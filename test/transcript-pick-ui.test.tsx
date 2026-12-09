// @vitest-environment jsdom
// The transcript has no pick controls (2026-11-12 ruling 4, carried out
// 2026-12-01): no pick button, no badge, no "picked only", no multi-step copy.
// A mark an old pick wrote is an ordinary mark and still reads as one; one
// step can still be copied with its provenance.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import TranscriptView from '../src/renderer/src/components/TranscriptView'

vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({ filter: { targetId: null, agentType: null, timeRange: null, inScopeOnly: false } }),
  toEventFilter: () => ({})
}))
vi.mock('../src/renderer/src/i18n/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))

const shell = (id: string, command: string, ts: number): unknown => ({
  id, timestamp: ts, operatorId: 'op', agentType: 'shell', targetId: '10.0.0.5',
  data: { subtype: 'command_end', command, stdout: `${command} output\nline 2`, exit_code: 0, terminalId: 't1' }
})

let markers: unknown[] = []
const clipboardWrite = vi.fn().mockResolvedValue(true)

beforeEach(() => {
  vi.clearAllMocks()
  markers = []
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: {
      queryPage: vi.fn().mockImplementation((opts: { agentType: string }) => Promise.resolve({
        items: opts.agentType === 'shell' ? [shell('s1', 'id', 1), shell('s2', 'whoami', 2)] : opts.agentType === 'marker' ? [...markers] : [],
        hasMore: false, nextCursor: null
      })),
      onNewBatch: () => () => {}
    },
    operators: { list: vi.fn().mockResolvedValue([]) },
    marker: { create: vi.fn() },
    clipboard: { writeText: clipboardWrite, readText: vi.fn().mockResolvedValue('') }
  }
})
afterEach(cleanup)

const mark = (id: string, data: Record<string, unknown>): unknown =>
  ({ id, timestamp: 3, operatorId: 'op', agentType: 'marker', targetId: '10.0.0.5', data })

describe('the transcript without picks', () => {
  it('offers no way to pick a step, to narrow to picked steps or to copy several', async () => {
    render(<TranscriptView />)
    await screen.findByText('$ whoami')
    expect(screen.queryByTestId('transcript-pick')).toBeNull()
    expect(screen.queryByTestId('transcript-picked-only')).toBeNull()
    expect(screen.queryByRole('button', { name: 'transcript.copyMd' })).toBeNull()
    expect(screen.queryByTestId('transcript-pick-badge')).toBeNull()
  })

  it('still reads a mark an old pick wrote, with its severity when it has one, and shows no badge on the step', async () => {
    markers = [
      mark('m-old', { title: 'Key step: whoami', severity: 'info', category: 'key_step', _causes: ['s2'] }),
      mark('m-new', { title: 'A mark with neither key' })
    ]
    render(<TranscriptView />)
    await screen.findByText('⚑ Key step: whoami')
    expect(screen.getByText('⚑ A mark with neither key')).not.toBeNull()
    // The old row keeps its severity as the block's side text; the new one has none.
    expect(screen.getAllByText('info')).toHaveLength(1)
    expect(screen.queryByTestId('transcript-pick-badge')).toBeNull()
  })

  it('copies one step whole, with its provenance', async () => {
    render(<TranscriptView />)
    await screen.findByText('$ id')
    // Newest first: 'id' (ts 1) is the second row.
    fireEvent.click(screen.getAllByTestId('transcript-copy-step')[1])
    await waitFor(() => expect(clipboardWrite).toHaveBeenCalled())
    const md = clipboardWrite.mock.calls[0][0] as string
    expect(md).toContain('snippet.events: `s1`')
    expect(md).toContain('snippet.session: `t1`')
    expect(md).toContain('id output\nline 2')
  })
})
