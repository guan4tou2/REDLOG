// @vitest-environment jsdom
// #397 review: an archived project has no setup to show again, so the Feed's
// empty state offers 「重新顯示設定」 only while the project can be written.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'
import { _resetShellState, setProjectReadOnly } from '../src/renderer/src/lib/shellStore'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

const parsed = { text: '', conditions: [], tokens: [] }
const snapshot = { chainedMaxRowId: 0, loggedMaxRowId: 0 }

afterEach(() => { cleanup(); vi.unstubAllGlobals(); _resetShellState() })

function empty(): void {
  vi.stubGlobal('redlog', {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: {
      onNewBatch: () => () => {},
      activityPage: vi.fn().mockResolvedValue({ items: [], totalGroups: 0, hasMore: false, snapshot }),
      cleanupTodoIds: vi.fn().mockResolvedValue([])
    }
  })
  render(<ActivityResults request={{ parsed, projectId: 'p' } as never} />)
}

it('offers to show the setup again on a writable project', async () => {
  empty()
  await screen.findByTestId('activity-empty')
  expect(screen.getByTestId('day0-reopen')).toBeTruthy()
})

it('offers nothing on an archived project', async () => {
  setProjectReadOnly(true)
  empty()
  await screen.findByTestId('activity-empty')
  expect(screen.queryByTestId('day0-reopen')).toBeNull()
})
