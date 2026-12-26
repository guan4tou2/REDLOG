// @vitest-environment jsdom
// UI v2 §13.7: Feed rows the main process names as cleanup to-dos read
// 「事後清理」; the renderer asks only about markers and decides nothing.
import { cleanup, render, screen, waitFor, within, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ActivitySummary } from '../src/core/activity-contract'
import type { RedLogEvent } from '../src/core/db/events'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'
import { useCleanupTodoIds } from '../src/renderer/src/hooks/useCleanupTodoIds'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

const parsed = { text: '', conditions: [], tokens: [] }
const snapshot = { chainedMaxRowId: 3, loggedMaxRowId: 3 }
const marker = (id: string, title: string): RedLogEvent => ({ id, timestamp: 1000, agentType: 'marker', engagementId: 'p', data: { title } }) as RedLogEvent
const todo = marker('todo', 'Delete shell.php')
const plain = marker('plain', 'note')
const shell = { id: 'cmd', timestamp: 900, agentType: 'shell', engagementId: 'p', data: { subtype: 'command_end', command: 'id' } } as RedLogEvent
const item = (anchor: RedLogEvent): ActivitySummary => ({ id: anchor.id, key: anchor.id, projectId: 'p', kind: anchor.agentType === 'shell' ? 'command' : 'marker', anchor, firstAt: anchor.timestamp, sourceCount: 1 }) as ActivitySummary

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('labels the to-do the main process names, and asks only about markers', async () => {
  const cleanupTodoIds = vi.fn().mockResolvedValue(['todo'])
  vi.stubGlobal('redlog', {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: {
      onNewBatch: () => () => {},
      activityPage: vi.fn().mockResolvedValue({ items: [item(todo), item(plain), item(shell)], totalGroups: 3, hasMore: false, snapshot }),
      cleanupTodoIds
    }
  })
  render(<ActivityResults request={{ parsed, projectId: 'p' } as never} />)
  await waitFor(() => expect(screen.getAllByTestId('cleanup-todo-label')).toHaveLength(1))
  expect(cleanupTodoIds).toHaveBeenCalledWith(['todo', 'plain'])
  const rows = screen.getAllByTestId('activity-row')
  const labelled = rows.filter(row => within(row).queryByTestId('cleanup-todo-label'))
  expect(labelled).toHaveLength(1)
  expect(labelled[0].getAttribute('data-activity-id')).toBe('todo')
  expect(within(labelled[0]).getByTestId('cleanup-todo-label').textContent).toBe('marker.cleanupTag')
})

it('shows no label when the lookup fails', async () => {
  vi.stubGlobal('redlog', { events: { cleanupTodoIds: vi.fn().mockRejectedValue(new Error('down')) } })
  const { result } = renderHook(() => useCleanupTodoIds('p', ['a']))
  await waitFor(() => expect(window.redlog.events.cleanupTodoIds).toHaveBeenCalled())
  expect(result.current.size).toBe(0)
})

it('asks in calls of at most 500 ids', async () => {
  const cleanupTodoIds = vi.fn().mockImplementation(async (ids: string[]) => ids.filter(id => id.endsWith('7')))
  vi.stubGlobal('redlog', { events: { cleanupTodoIds } })
  const ids = Array.from({ length: 1201 }, (_, i) => `m${i}`)
  const { result } = renderHook(() => useCleanupTodoIds('p', ids))
  await waitFor(() => expect(result.current.size).toBe(120))
  expect(cleanupTodoIds.mock.calls.map(([chunk]) => (chunk as string[]).length)).toEqual([500, 500, 201])
})
