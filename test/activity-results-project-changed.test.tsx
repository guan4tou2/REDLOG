// @vitest-environment jsdom
//
// #179: events:activityPage answers `{ ok: false, error: 'project-changed' }`
// instead of throwing. The list shows it as the failed read it showed before,
// with a retry, and never as an empty result.

import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

afterEach(() => { cleanup(); delete (window as { redlog?: unknown }).redlog })

it('shows a project-changed answer as a failed read, not as no results', async () => {
  const activityPage = vi.fn().mockResolvedValue({ ok: false, error: 'project-changed' })
  ;(window as unknown as { redlog: unknown }).redlog = {
    config: { get: async () => ({ engagement: { id: 'p' } }) },
    events: { activityPage, onNewBatch: () => () => {} }
  }
  render(<ActivityResults request={{ parsed: { text: '', conditions: [], tokens: [] }, filter: {}, excludeHousekeeping: true } as never} />)
  expect(await screen.findByText('search.failedTitle')).toBeTruthy()
  expect(screen.getByRole('alert').getAttribute('title')).toContain('project-changed')
  expect(activityPage).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p' }))
})
