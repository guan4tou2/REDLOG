// @vitest-environment jsdom
//
// Spec 069 T019 (dashboard): the page's title-only header, the record summary
// (a total, the recent markers, and what is wrong with the chain or anchor; the
// breakdown itself is the Evidence page's, #136 UX-012), the network card and
// the project summary. Each block says only what its data says.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DashboardView } from '../src/renderer/src/components/DashboardView'
import { I18nProvider } from '../src/renderer/src/i18n'
import { _resetCaptureHealth } from '../src/renderer/src/lib/captureHealthStore'
import { _resetIssues } from '../src/renderer/src/lib/issues'

const noop = (): void => {}
interface Opts {
  chained?: number; logged?: number; chainLen?: number
  anchors?: Array<{ createdAt: number; status: string }>
  markers?: Array<{ id: string; timestamp: number; data: Record<string, unknown> }>; markersFail?: boolean
  targets?: string[]; excludes?: string[]; opId?: string; ip?: Record<string, unknown> | null
}

function install(o: Opts = {}): void {
  const counts = { chained: o.chained ?? 120, logged: o.logged ?? 30 }
  const named: Record<string, Record<string, unknown>> = {
    capture: { health: async () => ({ verdict: 'healthy', hasRecorded: true, sources: [], lastEventAt: Date.now(), checkedAt: Date.now(), dbErrorTotal: 0, dbErrorFirstAt: null }) },
    events: {
      getCount: async (tier?: string) => (tier === 'logged' ? counts.logged : counts.chained), onNewBatch: () => noop,
      queryPage: async () => { if (o.markersFail) throw new Error('locked'); return { items: (o.markers ?? []).map(m => ({ agentType: 'marker', ...m })), hasMore: false, nextCursor: null } }
    },
    chain: { length: async () => o.chainLen ?? counts.chained, anchors: async () => o.anchors ?? [] },
    project: { active: async () => ({ createdAt: Date.now() - 60_000 }) },
    ip: { getStatus: async () => (o.ip === undefined ? { externalIP: '203.0.113.18', internalIP: '10.0.2.15', ipSafety: 'unknown', lastCheck: Date.now() } : o.ip), onStatus: () => noop },
    recording: { get: async () => true, onChange: () => noop },
    overlay: { isVisible: async () => false, onVisibilityChanged: () => noop },
    scope: { getObservationCount: async () => 0, isConfigured: async () => true, getLastRecompute: async () => null },
    loot: { getCount: async () => 0 },
    config: { get: async () => ({ engagement: { id: 'ENG-042' }, operator: { name: 'op-01', id: o.opId }, scope: { targets: o.targets ?? [], excludeTargets: o.excludes ?? [], warnOnViolation: true } }) },
    pivots: { getActive: async () => [], onChange: () => noop }
  }
  const area = (name: string): unknown => new Proxy(named[name] ?? {}, {
    get: (target, fn: string) => fn in target ? target[fn] : fn.startsWith('on') ? () => noop : async () => undefined
  })
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy({}, { get: (_t, name: string) => area(name) })
}
const show = (onNavigate: (v: string) => void = noop): void => {
  render(<I18nProvider><DashboardView onNavigate={onNavigate} projectName="Acme external" /></I18nProvider>)
}

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en'); _resetCaptureHealth(); _resetIssues() })
afterEach(() => { cleanup(); window.localStorage.clear() })

describe('dashboard header', () => {
  it('names the page and nothing else; freshness stays on the capture card, not in a standing note', async () => {
    install(); show()
    const header = await screen.findByTestId('dashboard-header')
    expect(header.querySelector('h1')?.textContent).toBe('Dashboard')
    expect(header.textContent).toBe('Dashboard')
    expect(screen.queryByTestId('dashboard-freshness-note')).toBeNull()
    expect(document.body.textContent).not.toContain('OVERVIEW')
    // The two places that state freshness: the per-source age cell and the card's subline.
    expect(await screen.findByTestId('capture-core-commands-age')).toBeTruthy()
    expect(screen.getByTestId('capture-core-http-age')).toBeTruthy()
    expect(screen.getByTestId('capture-subline').textContent?.length).toBeGreaterThan(0)
  })
})

describe('record summary', () => {
  it('shows one total, not the chain and local-only breakdown (#136)', async () => {
    install({ chained: 1960, logged: 224 }); show()
    await waitFor(() => expect(screen.getByTestId('dashboard-record-total').textContent).toBe('2,184'))
    const text = screen.getByTestId('dashboard-record-summary').textContent ?? ''
    expect(text).not.toMatch(/hash chain|Local-only|OTS/)
    expect(screen.queryByTestId('dashboard-anchor')).toBeNull()
  })

  it('opens the activity page', async () => {
    const go = vi.fn(); install(); show(go)
    fireEvent.click(await screen.findByTestId('dashboard-open-activity'))
    expect(go).toHaveBeenCalledWith('search')
  })

  it('lists the newest markers, leaves amendments out, and opens one on the timeline', async () => {
    const at = Date.now() - 60_000
    install({ markers: [
      { id: 'm-edit', timestamp: at + 2, data: { subtype: 'amended', markerId: 'm1', title: 'renamed' } },
      { id: 'm2', timestamp: at + 1, data: { title: 'Admin panel reachable' } },
      { id: 'm1', timestamp: at, data: { title: 'Got a shell' } }
    ] })
    const open = vi.fn()
    render(<I18nProvider><DashboardView onNavigate={noop} onOpenEvent={open} projectName="p" /></I18nProvider>)
    const rows = await screen.findAllByTestId('dashboard-marker')
    expect(rows.map(r => r.textContent)).toEqual([expect.stringContaining('Admin panel reachable'), expect.stringContaining('Got a shell')])
    fireEvent.click(rows[1])
    expect(open).toHaveBeenCalledWith('m1', at)
  })

  it('says there are no markers yet, and says a failed read as a failed read', async () => {
    install(); show()
    await waitFor(() => expect(screen.getByTestId('dashboard-recent-markers').textContent).toContain('No markers yet'))
    cleanup(); install({ markersFail: true }); show()
    await waitFor(() => expect(screen.getByTestId('dashboard-recent-markers').textContent).toContain('Could not be read'))
  })

  it('says nothing about a healthy anchor, and names a failed one', async () => {
    install({ anchors: [{ createdAt: Date.now() - 60_000, status: 'complete' }] }); show()
    await screen.findByTestId('dashboard-record-total')
    expect(screen.queryByTestId('dashboard-record-warning')).toBeNull()
    cleanup(); install({ anchors: [{ createdAt: Date.now() - 60_000, status: 'failed' }] }); show()
    expect((await screen.findByTestId('dashboard-record-warning')).textContent).toMatch(/anchoring failed/)
  })

  it('keeps the chain-drift warning under the numbers', async () => {
    install({ chained: 100, chainLen: 97 }); show()
    expect((await screen.findByTestId('dashboard-record-warning')).textContent).toMatch(/chain 97 ≠ events 100/)
  })
})

describe('network card', () => {
  it('shows the title, the safety state, and the external and internal address as rows', async () => {
    install(); show()
    const card = await screen.findByTestId('ip-status-card')
    await waitFor(() => expect(card.textContent).toContain('203.0.113.18'))
    expect(card.textContent).toContain('Current outbound connection')
    expect(card.textContent).toContain('Unknown IP')
    expect(card.textContent).toContain('10.0.2.15')
  })
})

describe('project summary', () => {
  it('flags a scope that has not been set, and opens the scope page', async () => {
    const go = vi.fn(); install({ targets: [] }); show(go)
    const state = await screen.findByTestId('dashboard-scope-state')
    expect(state.textContent).toBe('Not set')
    fireEvent.click(screen.getByTestId('dashboard-view-scope'))
    expect(go).toHaveBeenCalledWith('scope')
  })

  it('shows the rule count once a scope exists, and the project id and operator', async () => {
    install({ targets: ['10.10.0.0/16', 'acme.test'] }); show()
    expect((await screen.findByTestId('dashboard-scope-state')).textContent).toMatch(/^2 allowed/)
    const text = document.body.textContent ?? ''
    // The project's name is in the title bar; the summary carries its id.
    expect(text).toContain('ENG-042')
    expect(text).toContain('op-01')
  })
})

describe('project summary (Stitch 08)', () => {
  it('is titled as the project summary and the record overview, not by internal names', async () => {
    install(); show()
    await screen.findByTestId('dashboard-record-summary')
    expect(screen.getByText('Project summary')).toBeTruthy()
    expect(screen.getByText('Record overview')).toBeTruthy()
  })

  it('counts excluded targets next to the allowed ones, and names the operator id when there is one', async () => {
    install({ targets: ['a.test', 'b.test'], excludes: ['c.test'], opId: 'op-01' }); show()
    await waitFor(() => expect(screen.getByTestId('dashboard-scope-state').textContent).toBe('2 allowed / 1 excluded'))
    expect(screen.getByText('(op-01)')).toBeTruthy()
  })

  it('says nothing extra when nothing is excluded', async () => {
    install({ targets: ['a.test'] }); show()
    await waitFor(() => expect(screen.getByTestId('dashboard-scope-state').textContent).toBe('1 allowed'))
    expect(screen.queryByText(/\(op-/)).toBeNull()
  })
})
