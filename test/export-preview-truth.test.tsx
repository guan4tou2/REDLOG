// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExportMenu } from '../src/renderer/src/components/ExportMenu'
import { I18nProvider } from '../src/renderer/src/i18n'
import type { ExportDelivery } from '../src/core/export-delivery'

// The preview reshaped the resolved plan into an `ExportPreview` whose
// `hasScope` was always false, `screenshotEvents` always 0 and `snapshot` all
// zeros, and whose `inScope` was `included - maskedOutOfScope` — arithmetic,
// not a scope classification. An operator checking what they are about to hand
// to a client was reading numbers RedLog had made up.

const SCOPE = { targets: ['10.0.0.0/24', '*.corp.local'], excludeTargets: [], personalDomains: [] }

const plan = (over: Partial<ResolvedExportPlan> = {}): ResolvedExportPlan => ({
  id: 'plan-1',
  fingerprint: '1234567890abcdef',
  expiresAt: Date.now() + 10_000,
  snapshot: { chainedMaxRowId: 9, loggedMaxRowId: 4, takenAt: 1_700_000_000_000 },
  scopeFile: null,
  scopeFileState: 'none',
  scopeSnapshot: SCOPE,
  capabilities: { snapshot: true, boundedSubset: false, piiScrubbing: true, attachments: false },
  request: { format: 'json', subset: { kind: 'all' }, includeOutOfScope: false, scopeOnly: false, scrubPii: false, excludeAttachments: [], includeAttachments: [] },
  counts: {
    examined: 120, included: 100, inScope: 100, outOfScope: 5, includedOutOfScope: 0, deliveredByDecision: 0,
    unanswered: 3, operatorExcluded: 12, cleared: 0, reclassified: 0, redacted: 2,
    attachmentsIncluded: 0, attachmentsMissing: 0, attachmentsUnattributed: 0, attachmentsExcludedByOperator: 0, unsupported: 0
  },
  attachments: [],
  ...over
})

function install(p: ResolvedExportPlan, recent: ExportDelivery | null = null): void {
  const counts = { ...p.counts, included: 96, operatorExcluded: 11, outOfScope: 3, unanswered: 0, cleared: 0 }
  ;(window as unknown as { redlog: unknown }).redlog = {
    data: { recentExport: vi.fn(async () => ({ ok: true, delivery: recent })),
      resolveExportPlan: vi.fn(async () => ({ ok: true as const, plan: p })),
      executeExportPlan: vi.fn(async () => ({ ok: true as const, planId: p.id, fingerprint: 'x', artifactPath: '/tmp/x', counts, warnings: [], delivery: { artifactPath: '/tmp/x', format: 'json', completedAt: 1700000000000, availability: 'available' } }))
    },
    config: { get: async () => ({}) }
  }
}

const openJson = (): void => {
  fireEvent.click(screen.getByRole('button', { name: /Export/i }))

}

describe('the export preview shows only what the plan measured', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  const draw = async (p: ResolvedExportPlan): Promise<void> => {
    install(p)
    render(<I18nProvider><ExportMenu totalCount={120} /></I18nProvider>)
    openJson()
    await waitFor(() => expect(screen.getByTestId('export-preview-scope')).toBeTruthy())
  }

  it('shows the field count in one disclosure, then restores focus after the PII option recalculates the plan', async () => {
    await draw(plan({ redactionPreview: {
      fields: 101,
      entries: [{ at: 1_700_000_000_000, source: 'mark', field: 'previousCommand', rules: ['named', 'header'] }]
    } }))
    fireEvent.change(screen.getByLabelText('Other formats'), { target: { value: 'json' } })
    const summary = await screen.findByTestId('export-redaction-summary')
    expect(summary.textContent).toBe('Automatically masked fields (101)')
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('list', { name: 'Masked fields' })).toBeNull()
    fireEvent.click(summary)
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('list', { name: 'Masked fields' }).textContent).toContain('Previous command, named, header')
    expect(screen.getByText('100 more masked fields')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: /also mask operator information/i }))
    await waitFor(() => expect(window.redlog.data.resolveExportPlan).toHaveBeenLastCalledWith(
      expect.objectContaining({ scrubPii: true }), expect.anything()
    ))
    const checkbox = await screen.findByRole('checkbox', { name: /also mask operator information/i })
    expect(document.activeElement).toBe(checkbox)
    expect(screen.getByTestId('export-redaction-summary').getAttribute('aria-expanded')).toBe('true')
  })

  it('marks attachments that cannot be masked and allows their exclusion', async () => {
    const id = 'screenshots/a.jpg'
    await draw(plan({
      capabilities: { ...plan().capabilities, attachments: true },
      attachments: [{
        id, kind: 'screenshot', bytes: 10, targets: [], attribution: 'unattributed',
        status: 'included', unredactable: true
      }]
    }))
    const row = screen.getByTestId(`export-attachment-${id}`)
    expect(row.textContent).toContain('Cannot be masked')
    expect(screen.getByTestId('export-unredactable').textContent).toBe('1')
    expect(screen.getByTestId('export-details').contains(screen.getByTestId('export-unredactable'))).toBe(false)
    fireEvent.click(screen.getByTestId('export-details-toggle'))
    fireEvent.click(screen.getByRole('checkbox', { name: id }))
    await waitFor(() => expect(window.redlog.data.resolveExportPlan).toHaveBeenLastCalledWith(
      expect.objectContaining({ excludeAttachments: [id] }), expect.anything()
    ))
  })

  // The dialog opens on the format, the numbers and the button. What asks for
  // a look is never folded away, whatever else is.
  it('folds the plan facts, and never a warning', async () => {
    await draw(plan({
      scopeFile: '/p/scope.json', scopeFileState: 'unreadable',
      scopeSnapshot: { targets: [], excludeTargets: [], personalDomains: [] },
      capabilities: { ...plan().capabilities, attachments: true },
      counts: { ...plan().counts, cleared: 4, reclassified: 1, attachmentsIncluded: 9, attachmentsMissing: 2, attachmentsUnattributed: 3, unsupported: 6, truncatedOutputs: 7,
        pauseWindows: 8, interruptedRecordings: 1, interruptedCommands: 1, partialHttpFlows: 1, partialHttpFlowsOutside: 1,
        captureGaps: [{ reason: 'source-unreadable', gaps: 1, skippedUnits: 0, unknownAmount: 0 }] }
    } as Partial<ResolvedExportPlan>))
    const details = screen.getByTestId('export-details')
    expect(details.hidden).toBe(true)
    expect(screen.getByTestId('export-details-toggle').getAttribute('aria-expanded')).toBe('false')
    for (const fact of [/Plan fingerprint/, /Data snapshot/, /Save to/, /Total events/, /In scope/, /Entire approved snapshot/]) expect(details.textContent).toMatch(fact)
    // Everything drawn in the warning colour is outside the details.
    expect(details.querySelector('.text-redlog-warn')).toBeNull()
    const dialog = screen.getByRole('dialog').cloneNode(true) as HTMLElement
    dialog.querySelector('[data-testid="export-details"]')!.remove()
    for (const notice of [/Included\s*100/, /Unanswered\s*3/, /Out of scope.*5/, /Excluded\s*12/, /Cleared\s*4/, /Reclassified\s*1/, /scope\.json/,
      /Attachments missing\s*2/, /not linked to a target\s*3/, /Referenced attachments not included\s*6/, /cut short at capture\s*7/,
      /Recording pauses in this export\s*8/, /AI transcript could not be read/, /cut off by a crash\s*1/, /without a result\s*1/]) expect(dialog.textContent).toMatch(notice)
    fireEvent.click(screen.getByTestId('export-details-toggle'))
    expect(details.hidden).toBe(false)
  })

  it('shows the executed counts when export completes', async () => {
    await draw(plan())
    expect(screen.getByRole('dialog').textContent).toMatch(/Included\s*100/)
    fireEvent.click(screen.getByTestId('export-confirm'))
    const completion = await screen.findByTestId('export-completed')
    expect(screen.getByRole('heading', { name: 'Export complete' })).toBeTruthy()
    expect(completion.textContent).toMatch(/Included\s*96/)
    // FR-036: one line, only the reasons that withheld something.
    expect(screen.getByTestId('export-completed-withheld').textContent).toBe('Withheld 14 rows: Excluded 11, Out of scope 3')
  })

  it('names only the reasons that withheld rows, and no line when nothing was withheld', async () => {
    const receipt = (counts: Partial<ResolvedExportPlan['counts']>): ExportDelivery => ({
      artifactPath: '/tmp/older-export.json', format: 'json', completedAt: 1700000000000,
      availability: 'available', counts: { ...plan().counts, operatorExcluded: 0, outOfScope: 0, includedOutOfScope: 0, unanswered: 0, cleared: 0, ...counts }
    })
    const recentLine = async (r: ExportDelivery): Promise<string | undefined> => {
      install(plan(), r)
      render(<I18nProvider><ExportMenu totalCount={120} /></I18nProvider>)
      openJson()
      fireEvent.click(await screen.findByTestId('export-recent'))
      const counts = await screen.findByTestId('export-completed-counts')
      return counts.querySelector('[data-testid="export-completed-withheld"]')?.textContent ?? undefined
    }
    // Out-of-scope rows that were included this time were delivered: not withheld.
    expect(await recentLine(receipt({ cleared: 2, unanswered: 1, outOfScope: 5, includedOutOfScope: 5 }))).toBe('Withheld 3 rows: Unanswered 1, Cleared 2')
    cleanup()
    expect(await recentLine(receipt({ outOfScope: 4, includedOutOfScope: 1 }))).toBe('Withheld 3 rows: Out of scope 3')
    cleanup()
    expect(await recentLine(receipt({ outOfScope: 4, includedOutOfScope: 4 }))).toBeUndefined()
    cleanup()
    expect(await recentLine(receipt({}))).toBeUndefined()
  })

  it('titles a persisted receipt Last export even when it carries counts', async () => {
    install(plan(), {
      artifactPath: '/tmp/older-export.json', format: 'json', completedAt: 1700000000000,
      availability: 'available', counts: plan().counts
    })
    render(<I18nProvider><ExportMenu totalCount={120} /></I18nProvider>)
    openJson()
    fireEvent.click(await screen.findByTestId('export-recent'))
    expect(screen.getByRole('heading', { name: 'Last export' })).toBeTruthy()
    expect(screen.getByTestId('export-completed-counts').textContent).toMatch(/Included\s*100/)
  })

  it('names the real scope rather than claiming there is none', async () => {
    await draw(plan())
    const scope = screen.getByTestId('export-preview-scope').textContent ?? ''
    expect(scope).toContain('10.0.0.0/24')
    expect(scope).toContain('*.corp.local')
  })

  it('says scope is not set when it genuinely is not', async () => {
    await draw(plan({ scopeSnapshot: { targets: [], excludeTargets: [], personalDomains: [] } }))
    expect(screen.getByTestId('export-preview-scope').textContent).toMatch(/not set/i)
  })

  it.each(['unreadable', 'invalid', 'none', 'ok'] as const)('reports the scope file failure only when its state is %s', async scopeFileState => {
    const scopeFile = scopeFileState === 'none' ? null : '/project/scope.json'
    await draw(plan({ scopeFile, scopeFileState, scopeSnapshot: { targets: [], excludeTargets: [], personalDomains: [] } }))

    const warning = screen.queryByTestId('export-scope-file-unknown')
    if (scopeFileState === 'unreadable' || scopeFileState === 'invalid') {
      expect(warning?.textContent).toBe('Could not read the scope file /project/scope.json. The full scope is unknown.')
      expect(screen.queryByTestId('export-scope-unset')).toBeNull()
      expect(screen.getByTestId('export-preview-scope').textContent).toBe('Scope unknown')
      expect(screen.queryByTestId('export-preview-policy')).toBeNull()
    } else {
      expect(warning).toBeNull()
    }
  })

  it('says nothing is marked in or out of scope when no scope is set, and still lets the export go ahead', async () => {
    await draw(plan({ scopeSnapshot: { targets: [], excludeTargets: [], personalDomains: [] } }))
    expect(screen.getByTestId('export-scope-unset').textContent).toMatch(/nothing is marked in or out of scope/i)
    // Confirming is not blocked by the warning.
    expect((screen.getByTestId('export-confirm') as HTMLButtonElement).disabled).toBe(false)
  })

  it('offers "set a scope first" only when the menu can open Settings, and closes the dialog when used', async () => {
    const open = vi.fn()
    install(plan({ scopeSnapshot: { targets: [], excludeTargets: [], personalDomains: [] } }))
    render(<I18nProvider><ExportMenu totalCount={120} onOpenScopeSettings={open} /></I18nProvider>)
    openJson()
    await waitFor(() => expect(screen.getByTestId('export-set-scope')).toBeTruthy())
    fireEvent.click(screen.getByTestId('export-set-scope'))
    expect(open).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('export-dialog')).toBeNull()
  })

  it('has no set-scope action without a way to open Settings', async () => {
    await draw(plan({ scopeSnapshot: { targets: [], excludeTargets: [], personalDomains: [] } }))
    expect(screen.queryByTestId('export-set-scope')).toBeNull()
  })

  it('does not warn about an unset scope when one is set, and exclusions alone count as set', async () => {
    await draw(plan())
    expect(screen.queryByTestId('export-scope-unset')).toBeNull()
    cleanup()
    await draw(plan({ scopeSnapshot: { targets: [], excludeTargets: ['login.corp.local'], personalDomains: [] } }))
    expect(screen.queryByTestId('export-scope-unset')).toBeNull()
  })

  // FR-031: one section replaces the rows per withholding mechanism and the
  // masking policy line. Each row comes from plan.counts and shows only when
  // it has rows, except "Included", which is always there.
  it('shows each inclusion row only when it has rows, Included always', async () => {
    await draw(plan({ counts: { ...plan().counts, outOfScope: 0, unanswered: 0, operatorExcluded: 0 } }))
    const section = screen.getByTestId('export-inclusion').textContent ?? ''
    expect(section).toMatch(/Included\s*100/)
    expect(section).not.toMatch(/Out of scope|Unanswered|Excluded|Cleared|Reclassified/)
    cleanup()
    await draw(plan({ counts: { ...plan().counts, outOfScope: 5, unanswered: 3, operatorExcluded: 12, cleared: 4, reclassified: 1 } }))
    const full = screen.getByTestId('export-inclusion').textContent ?? ''
    expect(full).toMatch(/Out of scope.*5/)
    expect(full).toMatch(/Unanswered\s*3/)
    expect(full).toMatch(/Excluded\s*12/)
    expect(full).toMatch(/Cleared\s*4/)
    expect(full).toMatch(/Reclassified\s*1/)
  })

  // Ruling 30: rows the operator answered 交付 are their own row, not part of
  // In scope, and the rows still add up to what was examined.
  it('shows the Deliver row with its number when it has rows, after In scope, and not at 0', async () => {
    await draw(plan({ counts: { ...plan().counts, examined: 120, included: 100, inScope: 92, deliveredByDecision: 8, outOfScope: 5, unanswered: 3, operatorExcluded: 12 } }))
    const details = screen.getByTestId('export-details').textContent ?? ''
    expect(screen.getByTestId('export-inclusion-byDecision').textContent).toBe('8')
    expect(screen.getByTestId('export-inclusion-inScope').textContent).toBe('92')
    expect(details).toMatch(/In scope\s*92\s*Deliver\s*8/)
    // The rows that are counted add up to what was examined: in scope + deliver + out of scope + unanswered + excluded.
    const total = ['inScope', 'byDecision', 'outOfScope', 'unanswered', 'operatorExcluded']
      .map((key) => Number(screen.getByTestId(`export-inclusion-${key}`).textContent)).reduce((a, b) => a + b, 0)
    expect(total).toBe(120)
    cleanup()
    await draw(plan({ counts: { ...plan().counts, deliveredByDecision: 0 } }))
    expect(screen.queryByTestId('export-inclusion-byDecision')).toBeNull()
    expect(screen.getByTestId('export-details').textContent).not.toMatch(/Deliver/)
  })

  // Owner ruling 2026-12-25 §3: periodic screenshots are left out unless
  // picked. The preview says how many, as part of Excluded, and only when
  // there are some.
  it('shows how many periodic screenshots were left out, only when there are some', async () => {
    await draw(plan({ counts: { ...plan().counts, operatorExcluded: 7, automaticScreenshots: 5 } }))
    expect(screen.getByTestId('export-inclusion-automatic').textContent).toBe('5')
    expect(screen.getByTestId('export-details').textContent).toMatch(/Automatic screenshots left out\s*5/)
    cleanup()
    await draw(plan())
    expect(screen.queryByTestId('export-inclusion-automatic')).toBeNull()
  })

  it('shows how many in-scope rows are local addresses only when there are some (D39)', async () => {
    await draw(plan({ counts: { ...plan().counts, localInScope: 3 } }))
    expect(screen.getByTestId('export-inclusion-localInScope').textContent).toBe('3')
    cleanup()
    await draw(plan())
    expect(screen.queryByTestId('export-inclusion-localInScope')).toBeNull()
  })

  it('has no masking vocabulary left', async () => {
    await draw(plan())
    expect(screen.getByRole('dialog').textContent).not.toMatch(/masked|masking|No target|Dropped/i)
    expect(screen.queryByTestId('export-commands-note')).toBeNull()
  })

  it('labels the sanitized count as events changed, not fields', async () => {
    await draw(plan())
    const panel = screen.getByRole('dialog').textContent ?? ''
    expect(panel).toMatch(/Events with content changed\s*2/)
    expect(panel).not.toMatch(/Fields redacted/)
  })

  it('shows the measured in-scope count and no invented screenshot count', async () => {
    await draw(plan({ counts: { ...plan().counts, inScope: 97 } }))
    const panel = screen.getByRole('dialog').textContent ?? ''
    // `inScope` is what the resolver counted, not `included - outOfScope`.
    expect(panel).toMatch(/In scope\s*97/)
    expect(panel).not.toMatch(/Screenshots/i)
    // What the resolver did measure is still there.
    expect(panel).toContain('120')
    expect(panel).toContain('100')
  })

  it('spells out the time range and target of a bounded subset', async () => {
    await draw(plan({
      request: {
        format: 'timeline',
        subset: { kind: 'time-range', since: 1_700_000_000_000, before: 1_700_003_600_000, targetId: '10.0.0.5' },
        includeOutOfScope: false, scopeOnly: false, scrubPii: false, excludeAttachments: [], includeAttachments: []
      }
    }))
    const subset = screen.getByTestId('export-preview-subset').textContent ?? ''
    expect(subset).toMatch(/\d/)          // a real timestamp, not just "bounded"
    expect(subset).toContain('10.0.0.5')
  })

  it('names each policy decision, not one preset word', async () => {
    await draw(plan({
      request: { format: 'json', subset: { kind: 'all' }, includeOutOfScope: false, scopeOnly: true, scrubPii: true, excludeAttachments: [], includeAttachments: [] }
    }))
    const policy = screen.getByTestId('export-preview-policy').textContent ?? ''
    expect(policy).toBe('in-scope only, PII scrubbed')
  })

  it('has no Policy row when nothing was asked of the export', async () => {
    await draw(plan())
    expect(screen.queryByTestId('export-preview-policy')).toBeNull()
  })

  // Three different things that all used to read as "0 attachments".
  it('distinguishes a format that carries no attachments from none being found', async () => {
    await draw(plan())   // json: capabilities.attachments === false
    expect(screen.getByTestId('export-preview-no-attachments').textContent).toMatch(/carries none/i)
  })

  it('reports missing and unattributed attachments for a format that carries them', async () => {
    await draw(plan({
      capabilities: { snapshot: true, boundedSubset: false, piiScrubbing: false, attachments: true },
      counts: { ...plan().counts, attachmentsIncluded: 4, attachmentsMissing: 2, attachmentsUnattributed: 1 }
    }))
    expect(screen.queryByTestId('export-preview-no-attachments')).toBeNull()
    const panel = screen.getByRole('dialog').textContent ?? ''
    expect(panel).toMatch(/Attachments missing/i)
    expect(panel).toMatch(/Attachments not linked to a target/i)
  })

  // #290: a crash-recovered recording is cut off, not finished, and the
  // preview says so before the operator hands it over.
  it('names terminal recordings and commands a crash cut off, and only when there are any', async () => {
    await draw(plan({ counts: { ...plan().counts, interruptedRecordings: 1, interruptedCommands: 2 } }))
    const panel = screen.getByRole('dialog').textContent ?? ''
    expect(panel).toMatch(/Terminal recordings cut off by a crash\s*1/)
    expect(panel).toMatch(/Commands cut off without a result\s*2/)
    cleanup()
    await draw(plan())
    expect(screen.getByRole('dialog').textContent).not.toMatch(/cut off/)
  })
})

// #291 R14: a capture gap is a Known Gap. The preview names it per reason and
// shows an unrecorded amount as unknown; it never claims what was lost.
describe('the export preview names capture gaps', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  const draw = async (p: ResolvedExportPlan): Promise<void> => {
    install(p)
    render(<I18nProvider><ExportMenu totalCount={120} /></I18nProvider>)
    openJson()
    await waitFor(() => expect(screen.getByTestId('export-preview-scope')).toBeTruthy())
  }

  it('shows each reason with its skipped units, and an unknown amount as unknown', async () => {
    await draw(plan({ counts: { ...plan().counts, captureGaps: [
      { reason: 'delivery-unconfirmed', gaps: 1, skippedUnits: 0, unknownAmount: 1 },
      { reason: 'queue-full', gaps: 3, skippedUnits: 17, unknownAmount: 1 }
    ] } }))
    const panel = screen.getByRole('dialog').textContent ?? ''
    expect(panel).toMatch(/Capture gaps \(proxy queue full\)\s*3 gap\(s\), 17 skipped, amount unknown for 1/)
    expect(panel).toMatch(/Capture gaps \(HTTP delivery not confirmed\)\s*1 gap\(s\), amount unknown for 1/)
    expect(panel).not.toMatch(/not confirmed\)[^C]*0 skipped/)
  })

  // The reason is shown in words, the way the Timeline names the same gap; a
  // reason the preview does not know is shown as recorded, never dropped.
  it('names each known reason in words, and an unknown one as recorded', async () => {
    await draw(plan({ counts: { ...plan().counts, captureGaps: [
      { reason: 'gap-unsaved', gaps: 1, skippedUnits: 4, unknownAmount: 0 },
      { reason: 'project-switched', gaps: 1, skippedUnits: 2, unknownAmount: 0 },
      { reason: 'proxy-stopped', gaps: 1, skippedUnits: 3, unknownAmount: 0 },
      { reason: 'delivery-interrupted', gaps: 1, skippedUnits: 0, unknownAmount: 1 },
      { reason: 'some-new-reason', gaps: 1, skippedUnits: 0, unknownAmount: 1 },
      { reason: 'unspecified', gaps: 1, skippedUnits: 9, unknownAmount: 0 }
    ] } }))
    const panel = screen.getByRole('dialog').textContent ?? ''
    expect(panel).toMatch(/Capture gaps \(gap could not be saved\)\s*1 gap\(s\), 4 skipped/)
    expect(panel).toMatch(/Capture gaps \(another project was opened\)\s*1 gap\(s\), 2 skipped/)
    expect(panel).toMatch(/Capture gaps \(proxy stopped before sending\)\s*1 gap\(s\), 3 skipped/)
    expect(panel).toMatch(/Capture gaps \(proxy stopped while sending\)\s*1 gap\(s\), amount unknown for 1/)
    expect(panel).toMatch(/Capture gaps \(some-new-reason\)\s*1 gap\(s\), amount unknown for 1/)
    expect(panel).toMatch(/Capture gaps \(AI transcript lines skipped while paused\)\s*1 gap\(s\), 9 skipped/)
  })

  it('shows nothing when the selection holds no gap', async () => {
    await draw(plan())
    expect(screen.getByRole('dialog').textContent).not.toMatch(/Capture gaps/)
  })
})
