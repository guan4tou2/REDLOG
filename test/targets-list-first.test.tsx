// @vitest-environment jsdom
//
// Targets & scope, the list first (03-targets prototype). The page used to
// stack six layers of explanation above the first target; what it says now is
// the rules themselves and the targets, and the one fact the captions held
// that nothing else says: being listed is not being authorised.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ToastContainer } from '../src/renderer/src/components/Toast'
import { TargetView } from '../src/renderer/src/components/TargetView'
import { renderTargetsView } from './helpers/renderTargetsView'
import { ScopeStatus } from '../src/renderer/src/components/ScopeStatus'
import StatusBar from '../src/renderer/src/components/StatusBar'
import { _resetCaptureHealth } from '../src/renderer/src/lib/captureHealthStore'
import { _resetIssues } from '../src/renderer/src/lib/issues'
import { FilterProvider } from '../src/renderer/src/lib/FilterContext'
import { listRow } from '../src/renderer/src/lib/listRow'
import { installTimelineBridge } from './helpers/timeline-bridge'

type Redlog = Record<string, Record<string, unknown>>
const redlog = (): Redlog => (window as unknown as { redlog: Redlog }).redlog
const noop = (): void => {}

type Row = { target: string; eventCount: number; firstSeen: number; lastSeen: number }
function installTargets(rows: Row[], scope: { targets: string[]; excludeTargets: string[] } | Error = { targets: [], excludeTargets: [] }): void {
  installTimelineBridge()
  const r = redlog()
  r.events.aggregateTargets = async () => rows
  r.config = { get: vi.fn(async () => { if (scope instanceof Error) throw scope; return { engagement: { id: 'eng' }, scope } }), save: async () => true }
}
const mountTargets = (): void => {
  render(<I18nProvider><FilterProvider><TargetView onOpenInTimeline={noop} /></FilterProvider></I18nProvider>)
}

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en') })
afterEach(() => { cleanup(); window.localStorage.clear(); vi.restoreAllMocks() })

describe('G1: no explanation layers above the list', () => {
  // Asserted by structure, not by the removed sentences: the page says only
  // what is listed here (scripts/verify-i18n-assertions.mjs keeps removed copy
  // out of tests).
  // UI v2 PR 3a: the heading and tabs went; above the targets are the rules
  // strip and the two fixed rows, and no caption.
  it('above the list is the rules strip and the two fixed rows, with no heading or caption', async () => {
    installTargets([])
    redlog().scope = { getObservationCount: async () => 0 }
    renderTargetsView()
    await screen.findByText('Scope is not set')
    const strip = screen.getByTestId('targets-rules-strip')
    expect(Array.from(strip.children).map((c) => c.getAttribute('role') ?? (c.hasAttribute('data-scroll-gutter') ? 'gutter' : c.tagName))).toEqual(['status', 'gutter'])
    const master = screen.getByTestId('targets-master')
    expect(master.firstElementChild?.getAttribute('data-testid')).toBe('targets-fixed-rows')
    expect(Array.from(screen.getByTestId('targets-fixed-rows').querySelectorAll('button')).map((b) => b.dataset.targetsRow)).toEqual(['all', 'observations'])
  })

  it('above and below the list there is only the search, the filters and "listed is not authorised"', async () => {
    installTargets([{ target: '10.0.0.1', eventCount: 2, firstSeen: 1, lastSeen: 2 }])
    mountTargets()
    const list = await screen.findByRole('listbox')
    expect(screen.queryAllByRole('heading')).toHaveLength(0)
    const section = list.parentElement as HTMLElement
    const outside = Array.from(section.children).filter((c) => c !== list).map((c) => c.textContent).join('|')
    expect(outside).toBe('All 1In Scope —Out of Scope —Listed is not authorised')
    expect(section.nextElementSibling).toBeNull()
    expect(screen.getByTestId('targets-not-authorised').textContent).toBe('Listed is not authorised')
  })

  it('the observations tab has no record-integrity card and does not read the chain for it', async () => {
    const length = vi.fn(async () => 7)
    ;(window as unknown as { redlog: unknown }).redlog = {
      scope: {
        getObservations: async () => ({ rows: [{ id: 'v1', target: 'v1.example', command: 'curl v1.example', timestamp: 1, distance: 'excluded', judged: 'live', cleared: false }], truncated: false }),
        getObservationCount: async () => 1, isConfigured: async () => true, getLastRecompute: async () => null
      },
      chain: { length },
      events: { onNewBatch: () => noop }
    }
    render(<I18nProvider><ScopeStatus /></I18nProvider>)
    await screen.findByText('v1.example')
    // One panel heading: the observations'. The integrity card was the other.
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
    expect(screen.queryByTestId('scope-chain-entries')).toBeNull()
    await waitFor(() => expect(length).not.toHaveBeenCalled())
  })
})

describe('G2: a target is one line', () => {
  // 2026-11-18 12:00 local: "today" is fixed so the date rule is testable.
  const NOW = new Date(2026, 10, 18, 12, 0, 0).getTime()
  const at = (d: number, h: number, m: number, s = 0): number => new Date(2026, 10, d, h, m, s).getTime()
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW }) })
  afterEach(() => { vi.useRealTimers() })

  const rowOf = (name: string): HTMLElement => screen.getByText(name).closest('[role="option"]') as HTMLElement
  const visible = (el: Element | null): string => (el?.querySelector('[aria-hidden="true"]')?.textContent ?? '')

  it('renders the target on the shared list row', async () => {
    installTargets([{ target: '10.0.0.1', eventCount: 2, firstSeen: 1, lastSeen: 2 }])
    mountTargets()
    const address = await screen.findByText('10.0.0.1')
    const row = rowOf('10.0.0.1')
    const rule = row.parentElement!
    const background = rule.parentElement!
    expect([address, row, rule, background].map(el => [...el.classList])).toEqual([
      expect.arrayContaining(listRow.primary.split(' ')),
      expect.arrayContaining(`${listRow.box} ${listRow.focus}`.split(' ')),
      expect.arrayContaining(listRow.rule.split(' ')),
      expect.arrayContaining(`${listRow.background} ${listRow.hover}`.split(' '))
    ])
  })

  it('each of the four relations has its own shape and its own word', async () => {
    installTargets([
      { target: 'in.test', eventCount: 1, firstSeen: NOW, lastSeen: NOW },
      { target: 'out.test', eventCount: 1, firstSeen: NOW, lastSeen: NOW },
      { target: 'skip.test', eventCount: 1, firstSeen: NOW, lastSeen: NOW }
    ], { targets: ['in.test', 'skip.test'], excludeTargets: ['skip.test'] })
    mountTargets()
    await waitFor(() => expect(rowOf('out.test').textContent).toContain('Out of scope'))
    const relation = (name: string): Element | null => rowOf(name).querySelector('[data-testid="target-relation"]')
    expect(relation('in.test')?.textContent).toBe('●In scope')
    expect(relation('out.test')?.textContent).toBe('▲Out of scope')
    expect(relation('skip.test')?.textContent).toBe('▲Excluded')
    cleanup()

    installTargets([{ target: 'any.test', eventCount: 1, firstSeen: NOW, lastSeen: NOW }])
    mountTargets()
    await screen.findByText('any.test')
    await waitFor(() => expect(relation('any.test')?.textContent).toBe('–Not set'))
    cleanup()

    installTargets([{ target: 'any.test', eventCount: 1, firstSeen: NOW, lastSeen: NOW }], new Error('no config'))
    mountTargets()
    await screen.findByTestId('targets-scope-failed')
    expect(relation('any.test')?.textContent).toBe('○Scope unknown')
  })

  it('first and last seen carry the date when it is not today, and only the time today', async () => {
    installTargets([
      { target: 'today.test', eventCount: 4, firstSeen: at(18, 9, 1, 2), lastSeen: at(18, 11, 30, 5) },
      { target: 'days.test', eventCount: 12, firstSeen: at(17, 22, 4), lastSeen: at(18, 9, 31, 7) },
      { target: 'once.test', eventCount: 1, firstSeen: at(12, 23, 41), lastSeen: at(12, 23, 50) }
    ])
    mountTargets()
    await screen.findByText('today.test')
    const seen = (name: string): string => visible(rowOf(name).querySelector('[data-testid="target-seen"]'))
    expect(seen('today.test')).toBe('09:01:02 – 11:30:05')
    expect(seen('days.test')).toBe('11-17 22:04 – 09:31:07')
    expect(seen('once.test')).toBe('11-12 23:41 – 23:50')
  })

  it('labels are not repeated on every row: the count is a bare number with its words in the title', async () => {
    installTargets([{ target: 'a.test', eventCount: 12, firstSeen: NOW, lastSeen: NOW }])
    mountTargets()
    await screen.findByText('a.test')
    const row = rowOf('a.test')
    const count = row.querySelector('[data-testid="target-count"]') as HTMLElement
    expect(visible(count)).toBe('12')
    expect(count.getAttribute('title')).toBe('12 events')
    const shown = Array.from(row.querySelectorAll('[aria-hidden="true"]')).map((n) => n.textContent).join(' ')
    expect(shown).not.toMatch(/First|Last|events/)
  })

  it('says "working now" on the row of the target being worked on', async () => {
    installTargets([{ target: 'a.test', eventCount: 1, firstSeen: NOW, lastSeen: NOW }])
    redlog().targetContext = { get: async () => 'a.test', onChange: () => noop }
    mountTargets()
    await waitFor(() => expect(rowOf('a.test').textContent).toContain('Working now'))
  })
})

describe('G2: an observation carries its date when it is not today', () => {
  const NOW = new Date(2026, 10, 18, 12, 0, 0).getTime()
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW }) })
  afterEach(() => { vi.useRealTimers() })

  it('today is the time alone, another day has its date', async () => {
    const row = (id: string, ts: number): Record<string, unknown> => ({ id, target: `${id}.example`, command: 'curl', timestamp: ts, distance: 'excluded', judged: 'live', cleared: false })
    ;(window as unknown as { redlog: unknown }).redlog = {
      scope: {
        getObservations: async () => ({ rows: [row('today', new Date(2026, 10, 18, 9, 1, 2).getTime()), row('before', new Date(2026, 10, 16, 22, 4).getTime())], truncated: false }),
        getObservationCount: async () => 2, isConfigured: async () => true, getLastRecompute: async () => null
      },
      events: { onNewBatch: () => noop }
    }
    render(<I18nProvider><ScopeStatus /></I18nProvider>)
    await screen.findByText('today.example')
    expect(screen.getAllByTestId('scope-observation-time').map((n) => n.textContent?.trim())).toEqual(['09:01:02', '11-16 22:04'])
  })
})

describe('G3: the relation filters carry their numbers', () => {
  const rows: Row[] = [
    { target: 'in.test', eventCount: 1, firstSeen: 1, lastSeen: 3 },
    { target: 'out-a.test', eventCount: 1, firstSeen: 1, lastSeen: 2 },
    { target: 'out-b.test', eventCount: 1, firstSeen: 1, lastSeen: 1 }
  ]
  const filters = (): Record<string, { count: string; disabled: boolean }> => Object.fromEntries(
    Array.from(screen.getByRole('group', { name: 'Scope filter' }).querySelectorAll('button')).map((b) => [
      b.dataset.filter, { count: b.querySelector('[data-testid="targets-filter-count"]')?.textContent ?? '', disabled: b.disabled }
    ]))

  it('counts the whole project for each relation', async () => {
    installTargets(rows, { targets: ['in.test'], excludeTargets: [] })
    mountTargets()
    await waitFor(() => expect(filters().in_scope.count).toBe('1'))
    expect(filters()).toEqual({
      all: { count: '3', disabled: false }, in_scope: { count: '1', disabled: false }, out_scope: { count: '2', disabled: false }
    })
  })

  it('with no rule declared, or none readable, in and out are a dash and stay disabled', async () => {
    installTargets(rows)
    mountTargets()
    await screen.findByText('in.test')
    expect(filters()).toEqual({
      all: { count: '3', disabled: false }, in_scope: { count: '—', disabled: true }, out_scope: { count: '—', disabled: true }
    })
    cleanup()
    installTargets(rows, new Error('no config'))
    mountTargets()
    await screen.findByTestId('targets-scope-failed')
    expect(filters().out_scope).toEqual({ count: '—', disabled: true })
  })
})

describe('G4: the status card lists the rules', () => {
  const onOpenSettings = vi.fn()
  const mountHeader = (scope: { targets: string[]; excludeTargets: string[] } | Error): void => {
    installTargets([], scope)
    redlog().scope = { getObservationCount: async () => 0 }
    renderTargetsView('targets', { onOpenScopeSettings: onOpenSettings })
  }
  const rules = (): string[] => screen.queryAllByTestId('scope-rule').map((r) => `${r.dataset.kind}:${r.textContent}`)
  beforeEach(() => onOpenSettings.mockReset())

  it('shows each allowed and each excluded rule, the excluded ones marked by a word and "!"', async () => {
    mountHeader({ targets: ['10.10.10.0/24', 'app.example.test'], excludeTargets: ['10.10.10.20'] })
    await waitFor(() => expect(rules()).toEqual(['allow:10.10.10.0/24', 'allow:app.example.test', 'exclude:!10.10.10.20excluded']))
    expect(screen.queryByTestId('scope-rules-more')).toBeNull()
  })

  it('caps the list and offers all of it in place', async () => {
    mountHeader({ targets: Array.from({ length: 9 }, (_, i) => `10.0.0.${i}`), excludeTargets: ['x.test'] })
    await waitFor(() => expect(rules()).toHaveLength(6))
    expect(screen.getByTestId('scope-rules-more').textContent).toBe('Show all 10')
  })

  it('has one way to Settings, whatever the state', async () => {
    mountHeader({ targets: [], excludeTargets: [] })
    expect(await screen.findByText('Scope is not set')).toBeTruthy()
    const toSettings = screen.getAllByRole('button').filter((b) => /settings|scope rules/i.test(b.textContent ?? ''))
    expect(toSettings.map((b) => b.dataset.testid)).toEqual(['targets-scope-settings'])
  })

  it('exclusions with no allowed target are listed under "not set", never as a scope', async () => {
    mountHeader({ targets: [], excludeTargets: ['x.test'] })
    expect(await screen.findByText('Scope is not set')).toBeTruthy()
    expect(rules()).toEqual(['exclude:!x.testexcluded'])
  })

  it('a failed read lists no rules and keeps its retry', async () => {
    mountHeader(new Error('refused'))
    expect(await screen.findByText('Scope rules could not be read')).toBeTruthy()
    expect(rules()).toEqual([])
    expect(screen.getByTestId('scope-context-retry')).toBeTruthy()
  })
})

describe('G5: the expanded target', () => {
  // The primary action, "Open in Activity", is tested in
  // test/targets-open-in-timeline.test.tsx beside the other way out of a target.
  const expand = async (name: string): Promise<HTMLElement> => {
    fireEvent.click(await screen.findByText(name))
    return (await screen.findByTestId('target-actions'))
  }

  it('names the rule a target matched, allowed or excluded, and none where no rule decided', async () => {
    installTargets([
      { target: '10.0.0.5', eventCount: 1, firstSeen: 1, lastSeen: 3 },
      { target: '10.0.0.9', eventCount: 1, firstSeen: 1, lastSeen: 2 },
      { target: 'far.test', eventCount: 1, firstSeen: 1, lastSeen: 1 }
    ], { targets: ['10.0.0.0/24'], excludeTargets: ['10.0.0.9'] })
    mountTargets()
    await expand('10.0.0.5')
    expect(screen.getByTestId('target-matched-rule').textContent).toBe('Matches 10.0.0.0/24')
    await expand('10.0.0.9')
    expect(screen.getByTestId('target-matched-rule').textContent).toBe('Excluded by 10.0.0.9')
    await expand('far.test')
    expect(screen.queryByTestId('target-matched-rule')).toBeNull()
  })

  it('names no rule while none is declared', async () => {
    installTargets([{ target: '10.0.0.5', eventCount: 1, firstSeen: 1, lastSeen: 1 }])
    mountTargets()
    await expand('10.0.0.5')
    expect(screen.queryByTestId('target-matched-rule')).toBeNull()
  })
})

describe('G5: the working target can be cleared', () => {
  const setup = async (set: (t: string | null) => Promise<{ ok: boolean; target: string | null }>): Promise<void> => {
    installTargets([{ target: 'a.test', eventCount: 1, firstSeen: 1, lastSeen: 1 }])
    redlog().targetContext = { get: async () => 'a.test', set, onChange: () => noop }
    render(<I18nProvider><FilterProvider><TargetView onOpenInTimeline={noop} /><ToastContainer /></FilterProvider></I18nProvider>)
    fireEvent.click(await screen.findByText('a.test'))
    await screen.findByTestId('target-actions')
  }

  it('swaps "Work on this" for "Stop working on this", and clearing returns the row to idle', async () => {
    const set = vi.fn(async () => ({ ok: true, target: null as string | null }))
    await setup(set)
    await waitFor(() => expect(screen.getByTestId('target-stop-work')).toBeTruthy())
    expect(screen.queryByTestId('target-work-on')).toBeNull()
    expect(document.body.textContent).toContain('Working now')
    fireEvent.click(screen.getByTestId('target-stop-work'))
    await waitFor(() => expect(screen.getByTestId('target-work-on')).toBeTruthy())
    expect(set).toHaveBeenCalledWith(null)
    expect(screen.queryByTestId('target-stop-work')).toBeNull()
    expect(document.body.textContent).not.toContain('Working now')
  })

  it('keeps the selection and says so when clearing it fails', async () => {
    const set = vi.fn(async () => ({ ok: false, target: null as string | null }))
    await setup(set)
    fireEvent.click(await screen.findByTestId('target-stop-work'))
    expect(await screen.findByText('Could not switch the working target')).toBeTruthy()
    expect(screen.getByTestId('target-stop-work')).toBeTruthy()
    expect(document.body.textContent).toContain('Working now')
  })
})

describe('G6: the status bar scope chip leads to what it counts', () => {
  function installBar(observations: number): void {
    const named: Record<string, Record<string, unknown>> = {
      capture: { health: async () => ({ verdict: 'healthy', hasRecorded: true, sources: [], lastEventAt: Date.now(), checkedAt: Date.now(), dbErrorTotal: 0, dbErrorFirstAt: null }) },
      events: { getCount: async () => 5, onNewBatch: () => noop },
      recording: { get: async () => true, onChange: () => noop },
      scope: { getObservationCount: async () => observations, isConfigured: async () => true, getLastRecompute: async () => null },
      project: { active: async () => ({ createdAt: Date.now() - 60_000 }) }
    }
    const area = (name: string): unknown => new Proxy(named[name] ?? {}, {
      get: (target, fn: string) => fn in target ? target[fn] : fn.startsWith('on') ? () => noop : async () => undefined
    })
    ;(window as unknown as { redlog: unknown }).redlog = new Proxy({}, { get: (_t, name: string) => area(name) })
  }
  const clickChip = async (word: string): Promise<string | undefined> => {
    const navigate = vi.fn()
    window.addEventListener('redlog:navigate', navigate)
    try {
      render(<I18nProvider><StatusBar /></I18nProvider>)
      await waitFor(() => expect(screen.getByTestId('status-bar-scope-state').textContent).toBe(word))
      fireEvent.click(screen.getByTestId('status-bar-scope'))
      const detail = (navigate.mock.calls[0]?.[0] as CustomEvent | undefined)?.detail as { target: string; jump: boolean } | undefined
      // A link inside the page on screen: the way back is kept.
      expect(detail?.jump).toBe(true)
      return detail?.target
    } finally { window.removeEventListener('redlog:navigate', navigate) }
  }
  beforeEach(() => { _resetCaptureHealth(); _resetIssues() })

  it('with observations, opens the scope-observations tab', async () => {
    installBar(3)
    expect(await clickChip('SCOPE 3')).toBe('scope')
    expect(screen.getByTestId('status-bar-scope').getAttribute('aria-label')).toBe('Scope observations')
  })

  it('with none and the rules set, says nothing (B6)', async () => {
    installBar(0)
    render(<I18nProvider><StatusBar /></I18nProvider>)
    await screen.findByTestId('status-bar-ip-state')
    await waitFor(() => expect(screen.queryByTestId('status-bar-scope')).toBeNull())
  })
})
