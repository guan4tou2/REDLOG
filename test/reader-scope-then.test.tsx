// @vitest-environment jsdom
// Spec 077 T102 (FR-016, FR-117): the reader's first line adds a word when the
// row's scope at the time differs from its scope now. The word comes from main
// (`delivery:activitySelection`'s `scopeThen`); none is shown without it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ActivityReader } from '../src/renderer/src/components/ActivityReader'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
afterEach(cleanup)

function mount(selection: Record<string, unknown> | null): void {
  const event = { id: 'e', timestamp: 1, engagementId: 'p', sessionId: 's', operatorId: 'op', targetId: '10.0.0.5', agentType: 'shell', data: { subtype: 'command_end' } }
  ;(window as any).redlog = {
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }) },
    events: { activityMembers: vi.fn().mockResolvedValue({ items: [{ event, matched: true }], hasMore: false, sourceCount: 1, matchedCount: 1 }) },
    delivery: { activitySelection: vi.fn().mockResolvedValue(selection) }
  }
  render(<ActivityReader items={[{ id: 'e', kind: 'command', provider: null, firstAt: 1, anchor: event,
    matchedCount: 1, sourceCount: 1, contextCount: 0 } as any]} index={0} request={{ projectId: 'p' } as any}
    snapshot={{} as any} active filtering={false} hasMore={false} loading={false} onStep={vi.fn()} onClose={vi.fn()} />)
}

const base = { excluded: false, excludedIds: [], ruleLocked: false, pathRule: false }

describe('the reader\'s word for the scope at the time (Spec 077 FR-117)', () => {
  it('out of scope then: the delivery word and 「當時範圍外」', async () => {
    mount({ ...base, state: 'deliver', scopeThen: 'out-of-scope-then' })
    expect((await screen.findByTestId('reader-delivery-state')).textContent).toBe('activity.delivery.stateDeliver')
    expect((await screen.findByTestId('reader-scope-then')).textContent).toBe('activity.delivery.scopeThenOut')
  })

  it('unknown then: 「當時無法確認」', async () => {
    mount({ ...base, state: 'deliver', scopeThen: 'unknown-then' })
    expect((await screen.findByTestId('reader-scope-then')).textContent).toBe('activity.delivery.scopeThenUnknown')
  })

  it('no word when main sends none: then and now agree, or the row is older than the first version', async () => {
    mount({ ...base, state: 'deliver' })
    await screen.findByTestId('reader-delivery-state')
    expect(screen.queryByTestId('reader-scope-then')).toBeNull()
  })

  it('no word when the status cannot be read', async () => {
    mount(null)
    await screen.findByTestId('activity-reader')
    expect(screen.queryByTestId('reader-scope-then')).toBeNull()
  })
})
