// @vitest-environment jsdom
//
// The Evidence page: verification first (the header's line and three standing
// rows), then the count line and the export block. Every old way to reach
// verification lands on the page; screenshots and loot stay one
// action away; the dialog opens by event and only ExportMenu writes a file.

import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { EvidenceHeader } from '../src/renderer/src/components/EvidenceHeader'
import { EvidencePage } from '../src/renderer/src/components/EvidencePage'
import { ExportMenu } from '../src/renderer/src/components/ExportMenu'
import { OPEN_EXPORT_EVENT, EXPORT_DONE_EVENT } from '../src/renderer/src/lib/exportScope'
import { DEFAULT_ORDER, primaryLabelKey, shortcutNumberFor } from '../src/renderer/src/lib/sidebarOrder'
import { targetsPlaceFor } from '../src/renderer/src/lib/targetsRoute'
import { appShortcuts } from '../src/renderer/src/lib/shortcuts'
import { _resetIssues } from '../src/renderer/src/lib/issues'
import { noteOpenProject, setLastVerifyResult } from '../src/renderer/src/lib/verifyResultCache'

const NOW = Date.now()
const anchor: ChainAnchorInfo = {
  id: 'a1', headEventId: 'e2', headHash: 'f'.repeat(64), eventCount: 90,
  calendarReceipts: [{ calendar: 'https://a.pool.opentimestamps.org', ok: true }, { calendar: 'https://finney.calendar.eternitywall.com', ok: true }] as ChainAnchorInfo['calendarReceipts'],
  status: 'complete', createdAt: NOW - 60_000, completedAt: null
}

type Delivery = { artifactPath: string; format: string; completedAt: number; availability: string; counts?: { included: number } }
function install(over: { delivery?: Delivery | null; files?: number; shots?: number; marks?: number; casts?: number; addFile?: () => Promise<unknown> } = {}): void {
  const count = vi.fn(async (req: { filter: { agentType: string } }) => {
    const kind = req.filter.agentType
    return kind === 'file_transfer' ? over.files ?? 4 : kind === 'marker' ? over.marks ?? 5 : over.shots ?? 7
  })
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { count, onNewBatch: () => () => {}, castIndexStatus: vi.fn(async () => ({ total: over.casts ?? 3 })) },
    project: { active: vi.fn(async () => ({ id: 'p1', name: 'demo' })) },
    artifacts: { add: vi.fn(over.addFile ?? (async () => null)) },
    data: { recentExport: vi.fn(async () => ({ ok: true, delivery: over.delivery ?? null })) },
    chain: { anchors: vi.fn(async () => [anchor]), length: vi.fn(async () => 120), verify: vi.fn(), anchorNow: vi.fn(), upgrade: vi.fn() }
  }
}
beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en'); _resetIssues(); noteOpenProject('p1') })
afterEach(() => cleanup())

describe('verify block: standing rows', () => {
  const mountHeader = (): void => { render(<I18nProvider><EvidenceHeader page="evidence" onNavigate={vi.fn()} /></I18nProvider>) }

  it('says the chain length, the last anchor with its calendars and what is not anchored, before any verification', async () => {
    install()
    mountHeader()
    const rows = await screen.findByTestId('evidence-standing')
    await waitFor(() => expect(within(rows).getByTestId('standing-chain').textContent).toBe('120 events'))
    const anchorRow = within(rows).getByTestId('standing-anchor')
    expect(anchorRow.textContent).toContain('30 not anchored')
    expect(within(anchorRow).getByTestId('anchor-hosts').textContent).toBe('pool.opentimestamps.org, calendar.eternitywall.com')
    expect(within(rows).getByTestId('standing-signatures').textContent).toBe('Not verified yet')
  })

  it('says N of M signatures from the last verification result', async () => {
    install()
    setLastVerifyResult({ ok: true, walked: 120, anchor, anchorMatchesWalkedHead: true, signedCount: 100, unsignedCount: 15, noPubKeyCount: 5, authentication: 'none' } as never, { verifiedAt: Date.now(), projectId: 'p1' })
    mountHeader()
    await waitFor(() => expect(screen.getByTestId('standing-signatures').textContent).toBe('100 of 120'))
  })

  it('shows no standing rows on the two views, and the overview tab is the one selected on the Evidence page', async () => {
    install()
    render(<I18nProvider><EvidenceHeader page="loot" onNavigate={vi.fn()} /></I18nProvider>)
    expect(screen.queryByTestId('evidence-standing')).toBeNull()
    expect(screen.getByRole('tab', { selected: true }).textContent).toMatch(/Loot/)
    cleanup()
    mountHeader()
    // #138 S3: the overview is a tab, so the page it stands for selects it.
    expect(screen.getByRole('tab', { selected: true }).getAttribute('data-view-btn')).toBe('evidence')
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('data-view-btn'))).toEqual(['evidence', 'screenshots', 'loot'])
  })
})

describe('count line', () => {
  const mount = (onNavigate = vi.fn(), onOpenEvent = vi.fn(), onOpenActivityKind = vi.fn()): { onNavigate: typeof onNavigate; onOpenActivityKind: typeof onOpenActivityKind } => {
    render(<I18nProvider><EvidencePage onNavigate={onNavigate} onOpenActivityKind={onOpenActivityKind} onOpenEvent={onOpenEvent} /></I18nProvider>)
    return { onNavigate, onOpenActivityKind }
  }
  const text = (id: string): string | null => screen.getByTestId(id).textContent

  it('counts files, marks, screens and recordings from four reads', async () => {
    install({ files: 4, marks: 5, shots: 7, casts: 3 })
    mount()
    await waitFor(() => expect(text('evidence-count-casts')).toBe('Recording 3'))
    expect(text('evidence-count-files')).toBe('Files 4›')
    expect(text('evidence-count-marks')).toBe('Markers 5›')
    expect(text('evidence-count-screens')).toBe('Screens 7›')
    for (const agentType of ['file_transfer', 'screenshot', 'marker']) {
      expect(window.redlog.events.count).toHaveBeenCalledWith({ filter: { agentType } })
    }
    expect(screen.queryByTestId('evidence-count-link')).toBeNull()
  })

  it('opens Activity on files or on marks, and the Screens view on screens', async () => {
    install()
    const { onNavigate, onOpenActivityKind } = mount()
    await waitFor(() => expect(text('evidence-count-screens')).toBe('Screens 7›'))
    fireEvent.click(screen.getByTestId('evidence-count-files'))
    expect(onOpenActivityKind).toHaveBeenLastCalledWith('file_transfer')
    fireEvent.click(screen.getByTestId('evidence-count-marks'))
    expect(onOpenActivityKind).toHaveBeenLastCalledWith('marker')
    expect(onOpenActivityKind).toHaveBeenCalledTimes(2)
    expect(onNavigate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('evidence-count-screens'))
    expect(onNavigate).toHaveBeenCalledWith('screenshots')
  })

  it('leaves recordings as text: nothing lists them', async () => {
    install()
    mount()
    const casts = screen.getByTestId('evidence-count-casts')
    expect(casts.closest('button')).toBeNull()
    expect(casts.querySelector('button')).toBeNull()
    expect(casts.textContent).not.toContain('›')
  })

  it('shows a dash, not zero, for a count that could not be read', async () => {
    install()
    window.redlog.events.castIndexStatus = vi.fn(async () => { throw new Error('boom') })
    mount()
    await waitFor(() => expect(text('evidence-count-casts')).toBe('Recording —'))
    // The files count is a read of its own, not settled by the one above: on a
    // windows runner it was still pending here and read 'Files —›'.
    await waitFor(() => expect(text('evidence-count-files')).toBe('Files 4›'))
  })

  it('keeps the add-a-file action beside it', async () => {
    const addFile = vi.fn(async () => null)
    install({ addFile })
    mount()
    fireEvent.click(screen.getByTestId('evidence-add-file'))
    await waitFor(() => expect(addFile).toHaveBeenCalledOnce())
  })
})

describe('export block', () => {
  const mount = (): void => { render(<I18nProvider><EvidencePage onNavigate={vi.fn()} onOpenActivityKind={vi.fn()} onOpenEvent={vi.fn()} /></I18nProvider>) }
  const last = (): HTMLElement => screen.getByTestId('evidence-last-export')

  it('says none yet before any export', async () => {
    install({ delivery: null })
    mount()
    await waitFor(() => expect(last().textContent).toBe('None yet'))
  })

  it('names the last export: when, file, format, rows, and nothing about the file when it is there', async () => {
    install({ delivery: { artifactPath: '/tmp/out/case-1.zip', format: 'bundle', completedAt: NOW, availability: 'available', counts: { included: 1234 } } })
    mount()
    await waitFor(() => expect(last().textContent).toContain('case-1.zip'))
    expect(last().textContent).toContain('Evidence bundle (with verifier)')
    expect(last().textContent).toContain('1,234 events')
    expect(last().textContent).not.toMatch(/removed|cannot be accessed/)
  })

  it('says the file is gone when it was removed', async () => {
    install({ delivery: { artifactPath: 'C:\\out\\case-1.json', format: 'json', completedAt: NOW, availability: 'missing' } })
    mount()
    await waitFor(() => expect(last().textContent).toContain('case-1.json'))
    expect(last().textContent).toContain('The exported file has been removed')
  })

  it('reads the last export again when an export finishes', async () => {
    install({ delivery: null })
    mount()
    await waitFor(() => expect(last().textContent).toBe('None yet'))
    ;(window.redlog.data.recentExport as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, delivery: { artifactPath: '/x/new.json', format: 'json', completedAt: NOW, availability: 'available' } })
    act(() => { window.dispatchEvent(new Event(EXPORT_DONE_EVENT)) })
    await waitFor(() => expect(last().textContent).toContain('new.json'))
  })

  it('has one Export button, which asks for the dialog by event and writes nothing itself', async () => {
    install()
    mount()
    const heard = vi.fn()
    window.addEventListener(OPEN_EXPORT_EVENT, heard)
    fireEvent.click(screen.getByTestId('evidence-export-button'))
    window.removeEventListener(OPEN_EXPORT_EVENT, heard)
    expect(heard).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('button', { name: 'Export' })).toHaveLength(1)
  })
})

describe('the export dialog opens on the page\'s request', () => {
  it('opens the existing dialog when the event arrives, once', async () => {
    ;(window as unknown as { redlog: unknown }).redlog = {
      data: { recentExport: vi.fn(async () => ({ ok: true, delivery: null })), resolveExportPlan: vi.fn(() => new Promise(() => {})) }
    }
    render(<I18nProvider><ExportMenu totalCount={1} /></I18nProvider>)
    expect(screen.queryByTestId('export-dialog')).toBeNull()
    act(() => { window.dispatchEvent(new Event(OPEN_EXPORT_EVENT)) })
    await screen.findByTestId('export-dialog')
    act(() => { window.dispatchEvent(new Event(OPEN_EXPORT_EVENT)) })
    expect(screen.getAllByTestId('export-dialog')).toHaveLength(1)
  })
})

describe('where verification and the two views are reached', () => {
  const read = (p: string): string => fs.readFileSync(path.join(__dirname, '..', p), 'utf-8')

  it('takes slot 6, and screenshots and loot both belong to it', () => {
    expect(DEFAULT_ORDER[5]).toBe('evidence')
    expect(DEFAULT_ORDER).not.toContain('screenshots')
    expect(shortcutNumberFor('evidence')).toBe(6)
    // UI v2 PR 3a: all three are Targets' Facts & Loot tab, at their section.
    for (const v of ['evidence', 'screenshots', 'loot']) expect(targetsPlaceFor(v)).toMatchObject({ row: 'all', tab: 'facts' })
    expect(primaryLabelKey('evidence')).toBe('sidebar.evidence')
    expect(appShortcuts(DEFAULT_ORDER, true).find((s) => s.id === 'nav:evidence')?.keys).toBe('⌘6')
  })

  it('sends every integrity prompt to the evidence view', () => {
    expect(read('src/renderer/src/lib/chainActions.ts')).toMatch(/const VERIFY_VIEW = 'evidence'/)
    expect(read('src/renderer/src/components/StatusBar.tsx')).toMatch(/view: 'evidence',/)
    expect(read('src/renderer/src/components/StatusBar.tsx')).not.toMatch(/view: 'screenshots'/)
  })

  it('renders the page for the evidence view, inside the Targets view, beside its two sections', () => {
    // UI v2 PR 3a: Evidence, Screenshots and Loot are Facts & Loot's sections in
    // the one Targets view, which App mounts for all six old Targets ids.
    const app = read('src/renderer/src/App.tsx')
    const targets = read('src/renderer/src/components/targets/TargetsView.tsx')
    expect(app).toMatch(/<TargetsView[\s\S]{0,400}onOpenActivityKind=\{openActivityKind\}/)
    expect(app).toMatch(/<RecordingWorkspace[^>]*requestedKind=\{kindRequest\}/)
    expect(targets).toMatch(/section === 'files' && <EvidencePage[^>]*onOpenActivityKind=\{onOpenActivityKind\}/)
    expect(targets).toMatch(/section === 'screenshots' && <ScreenshotsView/)
    expect(targets).toMatch(/section === 'loot' && <LootPanel/)
    expect(targets).toMatch(/<EvidenceHeader page=\{SECTION_VIEW\[section\]\}/)
  })
})
