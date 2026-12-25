// @vitest-environment jsdom
//
// What the export dialog opens on, what it says once, and which formats it
// offers — found in a full-flow walk in a real window:
//   A. a project the operator has not narrowed opened on "current results",
//      so the default deliverable was labelled partial evidence;
//   B. "Hide personal traffic" was said twice, and a format that cannot scrub
//      PII showed a disabled checkbox plus a sentence saying so;
//   C. HAR was offered only from the HTTP page.
// The formats come in two tiers (owner, 2026-12-22, #138 S5): the evidence
// bundle and HAR are buttons in sight, the raw dumps are one select.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExportMenu } from '../src/renderer/src/components/ExportMenu'
import { I18nProvider } from '../src/renderer/src/i18n'
import { OPEN_EXPORT_EVENT, useContributeExport, type ViewExport } from '../src/renderer/src/lib/exportScope'
import { capabilitiesFor } from '../src/core/export-capabilities'

type Subset = NonNullable<ExportRequest['subset']>
const SNAP = { chainedMaxRowId: 1, loggedMaxRowId: 1, chainedCount: 1, loggedCount: 1, chainedTailId: 'a', loggedTailId: null, takenAt: 1 }
// What an untouched view sends as its filter (`toEventFilter`): only the
// default-on exclusion of non-work traffic.
const DEFAULT_FILTER = { hidePersonal: true }

function View({ value }: { value: ViewExport }): null { useContributeExport(value); return null }
function plan(request: ExportRequest): ResolvedExportPlan {
  return {
    id: 'p', fingerprint: `fp-${request.subset?.kind ?? 'all'}`, expiresAt: Date.now() + 60_000,
    request: { ...request, subset: request.subset ?? { kind: 'all' }, includeOutOfScope: !!request.includeOutOfScope, scrubPii: !!request.scrubPii, scopeOnly: false, excludeAttachments: request.excludeAttachments ?? [], includeAttachments: request.includeAttachments ?? [] },
    scopeFile: null, scopeFileState: 'none',
    scopeSnapshot: { targets: ['corp.test'], excludeTargets: [], personalDomains: [] },
    capabilities: capabilitiesFor(request.format), snapshot: { chainedMaxRowId: 5, loggedMaxRowId: 4, takenAt: 1000 },
    counts: { ...(request.format === 'har' ? { exchanges: 7 } : {}), examined: 9, included: 9, inScope: 9, outOfScope: 0, includedOutOfScope: 0, deliveredByDecision: 0, unanswered: 0, operatorExcluded: 0, cleared: 0, reclassified: 0, redacted: 0, attachmentsIncluded: 0, attachmentsMissing: 0, attachmentsUnattributed: 0, attachmentsExcludedByOperator: 0, unsupported: 0 },
    attachments: []
  }
}
let resolve: ReturnType<typeof vi.fn>
const open = (): void => { fireEvent.click(screen.getByLabelText('Export')) }
const ready = async (): Promise<void> => { await screen.findByTestId('export-confirm') }
const rangeValue = (): string => (screen.getByLabelText('Export range') as HTMLSelectElement).value
const format = (value: string): void => {
  if (value === 'bundle' || value === 'har') fireEvent.click(screen.getByTestId(`export-format-${value}`))
  else fireEvent.change(screen.getByLabelText('Other formats'), { target: { value } })
}
const pressed = (): string[] => within(screen.getByRole('group', { name: 'Export format' })).getAllByRole('button')
  .filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent ?? '')
const otherOptions = (): string[] => [...(screen.getByLabelText('Other formats') as HTMLSelectElement).options].filter(o => !o.disabled).map(o => o.value)
function draw(value?: ViewExport): void {
  render(<I18nProvider>{value && <View value={value} />}<ExportMenu totalCount={9} /></I18nProvider>)
}

beforeEach(() => {
  localStorage.clear()
  resolve = vi.fn(async (request: ExportRequest) => ({ ok: true, plan: plan(request) }))
  ;(window as unknown as { redlog: unknown }).redlog = { data: { recentExport: vi.fn(async () => ({ ok: true, delivery: null })), resolveExportPlan: resolve, executeExportPlan: vi.fn() } }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('A. the dialog opens on the whole project on every opening', () => {
  it('opens on the entire project from a page with no filter, resolving that plan once and no other', async () => {
    draw(); open(); await ready()
    expect(rangeValue()).toBe('all')
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve.mock.calls[0][0]).toMatchObject({ subset: { kind: 'all' } })
    expect(screen.queryByTestId('export-projection-notice')).toBeNull()
    expect(screen.getByText('fp-all')).toBeTruthy()
  })
  it('opens on the entire project from the HTTP page with an empty filter box', async () => {
    draw({ label: 'HTTP', request: { format: 'har', subset: { kind: 'selection', projection: 'http', filter: DEFAULT_FILTER, http: { text: '' } } } })
    open(); await ready()
    expect(rangeValue()).toBe('all')
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve.mock.calls[0][0]).toMatchObject({ format: 'har', subset: { kind: 'all' } })
  })
  it('opens on the whole project even when the view is narrowed, then lets the operator select current results', async () => {
    const subset: Subset = { kind: 'selection', projection: 'events', filter: { ...DEFAULT_FILTER, targetId: 'corp.test' }, query: '' }
    draw({ label: 'Search', request: { format: 'json', subset } }); open(); await ready()
    expect(rangeValue()).toBe('all')
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve.mock.calls[0][0]).toMatchObject({ subset: { kind: 'all' } })
    fireEvent.change(screen.getByLabelText('Export range'), { target: { value: 'current' } }); await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ subset })
    fireEvent.keyDown(window, { key: 'Escape' })
    open(); await ready()
    expect(rangeValue()).toBe('all')
  })
  it('keeps an exported session as its own subset', async () => {
    const subset: Subset = { kind: 'session', projectId: 'p', anchorEventId: 'e', snapshot: SNAP }
    draw({ label: 'Session', request: { format: 'json', subset } }); open(); await ready()
    expect(rangeValue()).toBe('all')
    fireEvent.change(screen.getByLabelText('Export range'), { target: { value: 'current' } }); await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ subset })
  })
  it('keeps the operator\'s range when the plan re-resolves', async () => {
    draw(); open(); await ready()
    fireEvent.change(screen.getByLabelText('Export range'), { target: { value: 'current' } }); await ready()
    format('ndjson'); await ready()
    expect(rangeValue()).toBe('current')
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ format: 'ndjson', subset: { kind: 'selection' } })
  })
})

describe('B. each fact said once', () => {
  it('names hiding personal traffic only in the selection summary', async () => {
    draw(); open(); await ready()
    fireEvent.change(screen.getByLabelText('Export range'), { target: { value: 'current' } }); await ready()
    const dialog = screen.getByRole('dialog').textContent ?? ''
    expect(dialog.split('Hide personal traffic').length - 1).toBe(1)
    expect(screen.getByTestId('export-preview-subset').textContent).toContain('Hide personal traffic')
  })
  it('says the current filter is not applied only when there is one to not apply', async () => {
    draw(); open(); await ready()
    expect(screen.queryByText('The whole project; the current filter is not applied')).toBeNull()
    cleanup()
    draw({ label: 'Search', request: { format: 'json', subset: { kind: 'selection', projection: 'events', filter: { targetId: 'corp.test' } } } })
    open(); await ready()
    fireEvent.change(screen.getByLabelText('Export range'), { target: { value: 'all' } }); await ready()
    expect(screen.getByText('The whole project; the current filter is not applied')).toBeTruthy()
  })
  it('shows no PII control for a format that cannot scrub, and no sentence about it', async () => {
    draw(); open(); await ready()
    expect(pressed()).toEqual(['Evidence bundle (with verifier)'])
    expect(screen.queryByLabelText(/scrub operator pii/i)).toBeNull()
    // The deleted sentence, by its meaning rather than its words.
    expect(screen.getByRole('dialog').textContent).not.toMatch(/cannot scrub/i)
    format('json'); await ready()
    expect(screen.getByLabelText(/scrub operator pii/i)).toBeTruthy()
  })
  it('never asks a format that cannot scrub to scrub, and the plan says nothing was scrubbed', async () => {
    draw(); open(); await ready()
    format('json'); await ready()
    fireEvent.click(screen.getByLabelText(/scrub operator pii/i)); await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ format: 'json', scrubPii: true })
    format('bundle'); await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ format: 'bundle', scrubPii: false })
    expect(screen.queryByTestId('export-preview-policy')).toBeNull()
    format('json'); await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ format: 'json', scrubPii: true })
  })
})

describe('C. the deliverables are in sight, the raw dumps behind one select', () => {
  it('shows the bundle and HAR as the two buttons of the format group, and nothing else', async () => {
    draw(); open(); await ready()
    const group = screen.getByRole('group', { name: 'Export format' })
    expect(within(group).getAllByRole('button').map(b => b.textContent)).toEqual(['Evidence bundle (with verifier)', 'HAR'])
    expect(pressed()).toEqual(['Evidence bundle (with verifier)'])
    const other = screen.getByLabelText('Other formats') as HTMLSelectElement
    expect(group.contains(other)).toBe(true)
    expect(other.value).toBe('')
    expect(otherOptions()).toEqual(['json', 'ndjson'])
  })
  it('offers HAR from a page that is not the HTTP page, with the exchange count', async () => {
    draw(); open(); await ready()
    format('har'); await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ format: 'har', subset: { kind: 'all' } })
    expect(pressed()).toEqual(['HAR'])
    expect(screen.getByText('HTTP exchanges: 7')).toBeTruthy()
  })
  it('does not offer HAR for an activity or a session, which it cannot carry', async () => {
    draw({ label: 'Session', request: { format: 'json', subset: { kind: 'session', projectId: 'p', anchorEventId: 'e', snapshot: SNAP } } })
    open(); await ready()
    expect(screen.queryByTestId('export-format-har')).toBeNull()
    expect(otherOptions()).toEqual(['json', 'ndjson'])
  })
  it('offers Markdown for a session that says its reading, and only the session (C3.3a)', async () => {
    const subset: Subset = { kind: 'session', projectId: 'p', anchorEventId: 'e', snapshot: SNAP }
    draw({ label: 'Session', request: { format: 'json', subset, transcriptMode: 'commands' } })
    open(); await ready()
    expect(otherOptions()).toEqual(['json', 'ndjson', 'markdown'])
    // A JSON export of the session does not carry the reading.
    expect(resolve.mock.lastCall?.[0]).not.toHaveProperty('transcriptMode')
    format('markdown'); await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ format: 'markdown', subset, transcriptMode: 'commands' })
    expect(rangeValue()).toBe('current')
    expect((screen.getByLabelText('Export range') as HTMLSelectElement).disabled).toBe(true)
  })
  it('opens on Markdown when the transcript\'s button asks, through the same preview', async () => {
    const subset: Subset = { kind: 'session', projectId: 'p', anchorEventId: 'e', snapshot: SNAP }
    draw({ label: 'Session', request: { format: 'json', subset, transcriptMode: 'full' } })
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_EXPORT_EVENT, { detail: { format: 'markdown' } })) })
    await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ format: 'markdown', subset, transcriptMode: 'full' })
    expect((screen.getByLabelText('Other formats') as HTMLSelectElement).value).toBe('markdown')
  })
  it('does not open on Markdown for a view that is not one session', async () => {
    draw()
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_EXPORT_EVENT, { detail: { format: 'markdown' } })) })
    await ready()
    expect(resolve.mock.lastCall?.[0]).not.toMatchObject({ format: 'markdown' })
    expect(otherOptions()).toEqual(['json', 'ndjson'])
  })
  it('picks a raw dump in one step, with neither button left pressed', async () => {
    draw(); open(); await ready()
    format('ndjson'); await ready()
    expect(resolve.mock.lastCall?.[0]).toMatchObject({ format: 'ndjson' })
    expect((screen.getByLabelText('Other formats') as HTMLSelectElement).value).toBe('ndjson')
    expect(pressed()).toEqual([])
    format('bundle'); await ready()
    expect((screen.getByLabelText('Other formats') as HTMLSelectElement).value).toBe('')
  })
  it('keeps the Timeline format with the Timeline, among the raw dumps', async () => {
    draw({ label: 'Timeline', request: { format: 'timeline', subset: { kind: 'selection', projection: 'events', filter: DEFAULT_FILTER } } })
    open(); await ready()
    expect(otherOptions()).toEqual(['json', 'ndjson', 'timeline'])
    expect((screen.getByLabelText('Other formats') as HTMLSelectElement).value).toBe('timeline')
    expect(pressed()).toEqual([])
  })
})
