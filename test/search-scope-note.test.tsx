// @vitest-environment jsdom
// What a content search does and does not read is said where it matters: a
// query that found nothing. It used to sit under every search as a disclosure.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function show(text: string, bodyCoverage?: unknown): Promise<HTMLElement> {
  vi.stubGlobal('redlog', {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: {
      onNewBatch: () => () => {},
      activityPage: vi.fn().mockResolvedValue({ items: [], totalGroups: 0, hasMore: false, snapshot: { chainedMaxRowId: 0, loggedMaxRowId: 0 }, bodyCoverage }),
      cleanupTodoIds: vi.fn().mockResolvedValue([])
    }
  })
  render(<ActivityResults request={{ parsed: { text, conditions: [], tokens: [] }, projectId: 'p' } as never} />)
  return screen.findByTestId('activity-empty')
}

it('explains the search scope when a query matches nothing', async () => {
  const empty = await show('nothing-like-this')
  expect(empty.contains(screen.getByTestId('search-scope-note'))).toBe(true)
  expect(empty.textContent).toContain('activity.noMatches')
})

it('says nothing about scope in an empty project that was not searched', async () => {
  await show('')
  expect(screen.queryByTestId('search-scope-note')).toBeNull()
})

it('still warns that saved content could not be read, whatever the result', async () => {
  await show('nothing-like-this', { failed: 2 })
  expect(screen.getByText('activity.coverage.failed')).toBeTruthy()
})
