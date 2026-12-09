// @vitest-environment jsdom

// Issue #38: the HTTP page says how many requests look like the operator's
// browser talking to itself, and lets the operator mark those hosts non-work.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

let policyKey = '0'
const sharedFilter: Record<string, unknown> = { targetId: null, agentType: null, timeRange: null, inScopeOnly: false }
vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({ filter: sharedFilter, scopePolicyKey: policyKey, personalDomains: [] }),
  toEventFilter: () => ({})
}))
const t = (key: string, vars?: Record<string, unknown>): string => vars ? `${key}:${JSON.stringify(vars)}` : key
vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t }) }))
vi.mock('../src/renderer/src/i18n/I18nContext', () => ({ useI18n: () => ({ t }) }))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn(), toastDeferred: vi.fn() }))
vi.mock('../src/renderer/src/lib/exportScope', () => ({ useContributeExport: () => {} }))
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (o: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: o.count }, (_, index) => ({ index, start: index * 42, end: (index + 1) * 42, size: 42, key: index })),
    getTotalSize: () => o.count * 42,
    scrollToIndex: () => {},
    measureElement: () => {}
  })
}))

type Reply = { ok: true; hosts: Array<{ host: string; requests: number }>; requests: number } | { ok: false }
const hostsReply: Reply = {
  ok: true, requests: 12,
  hosts: [{ host: 'telemetry.example', requests: 9 }, { host: 'update.example', requests: 3 }]
}

function mount(reply: Reply | (() => Promise<Reply>), personal = ['localhost', '127.0.0.1']) {
  const queryBackgroundHosts = vi.fn(typeof reply === 'function' ? reply : async () => reply)
  const patch = vi.fn(async (_p: unknown) => ({ ok: true }))
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: {
      queryHttpFlowPage: vi.fn(async () => ({ items: [], flowCount: 0, hasMore: false, nextCursor: null })),
      getById: vi.fn(async () => []),
      onNewBatch: () => () => {},
      queryBackgroundHosts
    },
    scope: { policy: async () => null },
    config: { get: vi.fn(async () => ({ engagement: { id: 'p1' }, scope: { personalDomains: personal } })), patch }
  }
  return { queryBackgroundHosts, patch }
}

async function panel(): Promise<void> {
  const { HttpHistoryPanel } = await import('../src/renderer/src/components/HttpHistoryPanel')
  render(<HttpHistoryPanel onOpenSettings={() => {}} />)
}

afterEach(() => { cleanup(); vi.clearAllMocks(); policyKey = '0' })

describe('browser background traffic line on the HTTP page', () => {
  it('shows the total and reads once on mount', async () => {
    const { queryBackgroundHosts } = mount(hostsReply)
    await panel()
    expect((await screen.findByTestId('background-hosts-line')).textContent).toBe('httpHistory.backgroundLine:{"count":12}')
    expect(queryBackgroundHosts).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a failed read', { ok: false } as Reply],
    ['no hosts', { ok: true, hosts: [], requests: 0 } as Reply]
  ])('renders nothing for %s', async (_name, reply) => {
    const { queryBackgroundHosts } = mount(reply)
    await panel()
    await screen.findByText('httpHistory.empty')
    await waitFor(() => expect(queryBackgroundHosts).toHaveBeenCalled())
    expect(screen.queryByTestId('background-hosts-line')).toBeNull()
    expect(screen.queryByRole('button', { name: 'httpHistory.backgroundReview' })).toBeNull()
  })

  it('renders nothing when the read rejects', async () => {
    mount(async () => { throw new Error('boom') })
    await panel()
    await screen.findByText('httpHistory.empty')
    expect(screen.queryByTestId('background-hosts-line')).toBeNull()
  })

  it('lists every host unchecked, and adds only the ones ticked after the existing domains', async () => {
    const { patch, queryBackgroundHosts } = mount(hostsReply)
    await panel()
    fireEvent.click(await screen.findByRole('button', { name: 'httpHistory.backgroundReview' }))
    const telemetry = screen.getByRole('checkbox', { name: 'telemetry.example' }) as HTMLInputElement
    const update = screen.getByRole('checkbox', { name: 'update.example' }) as HTMLInputElement
    expect([telemetry.checked, update.checked]).toEqual([false, false])
    fireEvent.click(telemetry)
    expect([telemetry.checked, update.checked]).toEqual([true, false])
    fireEvent.click(screen.getByRole('button', { name: 'httpHistory.backgroundAdd' }))
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch.mock.calls[0][0]).toEqual({
      ops: [{
        path: ['scope', 'personalDomains'],
        value: ['localhost', '127.0.0.1', 'telemetry.example'],
        base: ['localhost', '127.0.0.1']
      }],
      expectProjectId: 'p1'
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(queryBackgroundHosts).toHaveBeenCalledTimes(2))
  })

  it('opens with nothing to add, and the add button follows the ticks', async () => {
    const { patch } = mount(hostsReply)
    await panel()
    fireEvent.click(await screen.findByRole('button', { name: 'httpHistory.backgroundReview' }))
    const add = screen.getByRole('button', { name: 'httpHistory.backgroundAdd' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    fireEvent.click(add)
    expect(patch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'telemetry.example' }))
    expect(add.disabled).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: 'telemetry.example' }))
    expect(add.disabled).toBe(true)
  })

  it('ticks every host with one control, unticks them with the same one, and follows single ticks', async () => {
    const { patch } = mount(hostsReply)
    await panel()
    fireEvent.click(await screen.findByRole('button', { name: 'httpHistory.backgroundReview' }))
    const all = screen.getByRole('checkbox', { name: 'httpHistory.backgroundSelectAll' }) as HTMLInputElement
    const telemetry = screen.getByRole('checkbox', { name: 'telemetry.example' }) as HTMLInputElement
    const update = screen.getByRole('checkbox', { name: 'update.example' }) as HTMLInputElement
    expect(all.checked).toBe(false)
    expect(screen.getByTestId('background-hosts-list').contains(all)).toBe(false)
    fireEvent.click(all)
    expect([all.checked, telemetry.checked, update.checked]).toEqual([true, true, true])
    fireEvent.click(all)
    expect([all.checked, telemetry.checked, update.checked]).toEqual([false, false, false])
    fireEvent.click(telemetry)
    expect(all.checked).toBe(false)
    fireEvent.click(update)
    expect(all.checked).toBe(true)
    fireEvent.click(update)
    fireEvent.click(all)
    fireEvent.click(screen.getByRole('button', { name: 'httpHistory.backgroundAdd' }))
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch.mock.calls[0][0].ops[0].value).toEqual(['localhost', '127.0.0.1', 'telemetry.example', 'update.example'])
  })

  it('offers no select-all for a single host', async () => {
    mount({ ok: true, hosts: [{ host: 'update.example', requests: 3 }], requests: 3 })
    await panel()
    fireEvent.click(await screen.findByRole('button', { name: 'httpHistory.backgroundReview' }))
    expect(screen.getByRole('checkbox', { name: 'update.example' })).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'httpHistory.backgroundSelectAll' })).toBeNull()
  })

  it('keeps the list open and says so when the add fails', async () => {
    const { patch } = mount(hostsReply)
    patch.mockResolvedValueOnce({ ok: false })
    await panel()
    fireEvent.click(await screen.findByRole('button', { name: 'httpHistory.backgroundReview' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'telemetry.example' }))
    fireEvent.click(screen.getByRole('button', { name: 'httpHistory.backgroundAdd' }))
    expect((await screen.findByRole('alert')).textContent).toBe('httpHistory.backgroundAddFailed')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('announces the config change after an add that was written, and not after one that was refused', async () => {
    const { patch } = mount(hostsReply)
    const saved = vi.fn()
    window.addEventListener('redlog:config-saved', saved)
    try {
      patch.mockResolvedValueOnce({ ok: false })
      await panel()
      fireEvent.click(await screen.findByRole('button', { name: 'httpHistory.backgroundReview' }))
      fireEvent.click(screen.getByRole('checkbox', { name: 'telemetry.example' }))
      fireEvent.click(screen.getByRole('button', { name: 'httpHistory.backgroundAdd' }))
      await screen.findByRole('alert')
      expect(saved).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'httpHistory.backgroundAdd' }))
      await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
    } finally {
      window.removeEventListener('redlog:config-saved', saved)
    }
  })

  it('reads again when the scope policy changes', async () => {
    const { queryBackgroundHosts } = mount(hostsReply)
    const { HttpHistoryPanel } = await import('../src/renderer/src/components/HttpHistoryPanel')
    const view = render(<HttpHistoryPanel onOpenSettings={() => {}} />)
    await screen.findByTestId('background-hosts-line')
    expect(queryBackgroundHosts).toHaveBeenCalledTimes(1)
    policyKey = '1'
    view.rerender(<HttpHistoryPanel onOpenSettings={() => {}} />)
    await waitFor(() => expect(queryBackgroundHosts).toHaveBeenCalledTimes(2))
  })

  it('says what adding does and where to undo it', async () => {
    mount(hostsReply)
    await panel()
    fireEvent.click(await screen.findByRole('button', { name: 'httpHistory.backgroundReview' }))
    expect(screen.getByRole('dialog').textContent).toContain('httpHistory.backgroundAddEffect')
  })

  it('keeps what adding does, and a failed add, outside the part that scrolls', async () => {
    const { patch } = mount(hostsReply)
    patch.mockResolvedValueOnce({ ok: false })
    await panel()
    fireEvent.click(await screen.findByRole('button', { name: 'httpHistory.backgroundReview' }))
    const list = screen.getByTestId('background-hosts-list')
    expect(list.className).toContain('overflow-y-auto')
    expect(list.contains(screen.getByRole('checkbox', { name: 'update.example' }))).toBe(true)
    expect(list.contains(screen.getByText('httpHistory.backgroundAddEffect'))).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: 'telemetry.example' }))
    fireEvent.click(screen.getByRole('button', { name: 'httpHistory.backgroundAdd' }))
    expect(list.contains(await screen.findByRole('alert'))).toBe(false)
  })

  it('reads when the page is shown, not while it is kept in the background', async () => {
    const { queryBackgroundHosts } = mount(hostsReply)
    const { HttpHistoryPanel } = await import('../src/renderer/src/components/HttpHistoryPanel')
    const view = render(<HttpHistoryPanel onOpenSettings={() => {}} active={false} />)
    await Promise.resolve()
    expect(queryBackgroundHosts).not.toHaveBeenCalled()
    view.rerender(<HttpHistoryPanel onOpenSettings={() => {}} active />)
    await screen.findByTestId('background-hosts-line')
    expect(queryBackgroundHosts).toHaveBeenCalledTimes(1)
  })
})
