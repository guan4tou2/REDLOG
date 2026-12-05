// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ScopeStatus } from '../src/renderer/src/components/ScopeStatus'
import { listRow } from '../src/renderer/src/lib/listRow'

// The Scope & Evidence page against a stubbed bridge. Its rows are a window,
// the newest records the read model returns (queryScopeObservationRows), while
// the status bar counts every standing violation in the chain. The page must
// not claim anything only the whole chain can know from the window alone: a
// total, or "no out-of-scope observations" (TESTING.md G-S3).

interface Row {
  id: string
  target: string
  command: string
  timestamp: number
  distance: string
  judged: 'live' | 'retroactive'
  cleared: boolean
}
const row = (id: string, over: Partial<Row> = {}): Row => ({
  id, target: `${id}.example`, command: `curl ${id}.example`, timestamp: 1_700_000_000_000,
  distance: 'excluded', judged: 'live', cleared: false, ...over
})

const SCOPE = { targets: ['app.acme.test', '10.20.0.0/24'], excludeTargets: [] as string[] }
const seen = (target: string) => ({ target, eventCount: 4, firstSeen: 1, lastSeen: 2 })

function installBridge(page: { rows: Row[]; truncated: boolean }, standing: number, targets: string[] = []): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    scope: {
      getObservations: async () => page,
      getObservationCount: async () => standing,
      isConfigured: async () => true,
      getLastRecompute: async () => null
    },
    config: { get: async () => ({ scope: SCOPE }) },
    chain: { length: async () => 0 },
    events: { onNewBatch: () => () => {}, aggregateTargets: async () => targets.map(seen) }
  }
}

const open = async (): Promise<void> => {
  render(<I18nProvider><ScopeStatus /></I18nProvider>)
  await screen.findByText('Out-of-scope observations')
}

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en') })
afterEach(() => cleanup())

describe('Scope & Evidence page', () => {
  it('renders an observation on the shared list row', async () => {
    installBridge({ rows: [row('v1')], truncated: false }, 1)
    await open()
    const item = screen.getByTestId('scope-judged-live')
    const rule = item.parentElement!
    const background = rule.parentElement!
    expect([item, rule, background].map(el => [...el.classList])).toEqual([
      expect.arrayContaining(listRow.focus.split(' ')),
      expect.arrayContaining(listRow.rule.split(' ')),
      expect.arrayContaining(`${listRow.background} ${listRow.hover}`.split(' '))
    ])
  })

  it('expands the recorded basis and full source command without silently changing scope', async () => {
    installBridge({ rows: [row('v1')], truncated: false }, 1)
    const full = 'curl https://v1.example/' + 'argument'.repeat(100)
    window.redlog.events.getById = vi.fn(async ids => ids[0] === 'v1'
      ? [{ id: 'v1', data: { matched_by: '*.example', _causes: ['source'] } }]
      : [{ id: 'source', agentType: 'shell', data: { command: full } }]) as never
    const onOpenSettings = vi.fn()
    render(<I18nProvider><ScopeStatus onOpenSettings={onOpenSettings} /></I18nProvider>)
    fireEvent.click(await screen.findByTestId('scope-judged-live'))
    expect(await screen.findByText(full)).toBeTruthy()
    // Stitch 02: reason, rule and source event sit in three separate cells.
    const facts = screen.getByTestId('scope-observation-facts')
    expect(within(facts).getByText('Matched exclusion rule')).toBeTruthy()
    expect(within(facts).getByText('*.example')).toBeTruthy()
    expect(within(facts).getByText('Source event time')).toBeTruthy()
    expect(onOpenSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Edit related scope rules' }))
    expect(onOpenSettings).toHaveBeenCalledWith('v1.example')
  })

  // getLastRecompute used to be here too. Since #691 it is an auxiliary read
  // that fails on its own without failing the page: test/scope-status-aux-reads.test.tsx.
  it.each(['getObservations'] as const)('shows a failed %s read and recovers on retry without claiming an empty result', async method => {
    installBridge({ rows: [], truncated: false }, 0)
    vi.spyOn(window.redlog.scope, method).mockRejectedValueOnce(new Error('read refused'))
    render(<I18nProvider><ScopeStatus /></I18nProvider>)
    expect((await screen.findByRole('alert')).textContent).toContain('read refused')
    expect(screen.queryByText('No out-of-scope observations')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry', exact: true }))
    await screen.findByText('Out-of-scope observations')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('No out-of-scope observations')).toBeTruthy()
  })

  it('counts the violations the status bar counts, not the ones in the window', async () => {
    installBridge({ rows: [row('a'), row('b'), row('c')], truncated: true }, 7)
    await open()
    const label = screen.getByText('observations still standing')
    expect(label.previousElementSibling?.textContent).toBe('7')
  })

  it('says the list is cut whenever it is, even with no standing row in the window', async () => {
    // The newest records were all withdrawn; older ones still stand.
    installBridge({ rows: [row('a', { cleared: true }), row('b', { cleared: true })], truncated: true }, 2)
    await open()
    expect(screen.queryByTestId('scope-truncated')).not.toBeNull()
  })

  it('says no observation was recorded while a violation stands, never', async () => {
    installBridge({ rows: [], truncated: false }, 1)
    await open()
    expect(screen.queryByText('No out-of-scope observations')).toBeNull()
  })

  it('says it when nothing stands and nothing was recorded', async () => {
    installBridge({ rows: [], truncated: false }, 0)
    await open()
    expect(screen.queryByText('No out-of-scope observations')).not.toBeNull()
  })

  // The default alert floor reports excluded and adjacent hosts only, so a host
  // unrelated to the scope is out of scope on the Targets tab and produces no
  // observation here. "Nothing was recorded" is true; "every command was in
  // scope" is not, and the two tabs of one page must not contradict each other.
  it('claims no more than "nothing recorded", and counts the out-of-scope targets that produced no observation', async () => {
    installBridge({ rows: [], truncated: false }, 0, ['app.acme.test', 'cdn.thirdparty.test', '10.20.0.5', 'other.example'])
    await open()
    expect(screen.getByText('No out-of-scope observations')).toBeTruthy()
    expect(screen.queryByText(/All commands/)).toBeNull()
    const label = await screen.findByText('out-of-scope targets produced no observation')
    expect(label.previousElementSibling?.textContent).toBe('2')
  })

  it('adds no count when every recorded target is in scope', async () => {
    installBridge({ rows: [], truncated: false }, 0, ['app.acme.test', '10.20.0.5'])
    await open()
    expect(screen.getByText('No out-of-scope observations')).toBeTruthy()
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByText('out-of-scope targets produced no observation')).toBeNull()
  })
  it('points an unconfigured scope at the settings page that owns the rules', async () => {
    installBridge({ rows: [], truncated: false }, 0)
    window.redlog.scope.isConfigured = vi.fn(async () => false)
    render(<I18nProvider><ScopeStatus onOpenSettings={vi.fn()} /></I18nProvider>)
    expect(await screen.findByText(/Settings ▸/)).toBeTruthy()
    expect(screen.queryByText('No out-of-scope observations')).toBeNull()
  })

  // The page header's "Set scope rules" button already opens Settings ▸ scope,
  // where the rule tester lives; a second link at the foot of the page went to
  // the same place.
  it('leaves the way to the scope settings to the page header', async () => {
    installBridge({ rows: [], truncated: false }, 0)
    render(<I18nProvider><ScopeStatus onOpenSettings={vi.fn()} /></I18nProvider>)
    await screen.findByText('Out-of-scope observations')
    expect(screen.queryByRole('button', { name: /Settings ▸/ })).toBeNull()
    expect(screen.queryByText(/testing whether a target matches/)).toBeNull()
  })


  it('keeps cleared history reachable once every violation is withdrawn', async () => {
    installBridge({ rows: [row('a', { cleared: true })], truncated: false }, 0)
    await open()
    const toggle = screen.getByTestId('scope-show-cleared') as HTMLInputElement
    expect(screen.queryByText('a.example')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByText('a.example')).toBeTruthy()
  })

  it('opens the event that caused a violation, not the row written afterwards', async () => {
    installBridge({ rows: [{ ...row('v1'), sourceTs: 1_699_999_000_000 } as Row], truncated: false }, 1)
    window.redlog.events.getById = vi.fn(async ids => ids[0] === 'v1'
      ? [{ id: 'v1', data: { _causes: ['recompute', 'cmd'] } }]
      : [{ id: 'recompute', agentType: 'system', timestamp: 5, data: {} }, { id: 'cmd', agentType: 'shell', timestamp: 1_699_999_000_000, data: {} }]) as never
    const onOpenInTimeline = vi.fn()
    render(<I18nProvider><ScopeStatus onOpenInTimeline={onOpenInTimeline} /></I18nProvider>)
    fireEvent.click(await screen.findByTestId('scope-judged-live'))
    fireEvent.click(await screen.findByRole('button', { name: 'Locate in timeline' }))
    await vi.waitFor(() => expect(onOpenInTimeline).toHaveBeenCalledWith('cmd', 1_699_999_000_000))
  })
})

it('11: Enter expands the same observation as click; modified Enter navigates', async () => {
  installBridge({ rows: [row('v1')], truncated: false }, 1)
  window.redlog.events.getById = vi.fn(async () => []) as never
  const navigate = vi.fn()
  render(<I18nProvider><ScopeStatus onOpenInTimeline={navigate} /></I18nProvider>)
  const item = (await screen.findByTestId('scope-judged-live')).closest('[aria-expanded]')!
  fireEvent.keyDown(item, { key: 'Home' })
  fireEvent.keyDown(item, { key: 'Enter' })
  expect(item.getAttribute('aria-expanded')).toBe('true')
  expect(navigate).not.toHaveBeenCalled()
  fireEvent.keyDown(item, { key: 'Enter' })
  expect(item.getAttribute('aria-expanded')).toBe('false')
  fireEvent.keyDown(item, { key: 'Enter', ctrlKey: true })
  await vi.waitFor(() => expect(navigate).toHaveBeenCalled())
})
