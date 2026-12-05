// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ExportMenu } from '../src/renderer/src/components/ExportMenu'

// FR-031 / S19: out-of-scope rows stay out of an export unless the operator
// ticks "Include this time" on the Out of scope row. Ticking re-resolves the
// plan with includeOutOfScope: true (FR-035); the row, its number and the
// checkbox stay so the choice can be taken back.

let requests: Array<{ includeOutOfScope?: boolean }> = []
let executeCalls = 0
function installBridge(outOfScope = 2, failResolve = false): void {
  requests = []
  executeCalls = 0
  ;(window as unknown as { redlog: unknown }).redlog = {
    data: { recentExport: vi.fn(async () => ({ ok: true, delivery: null })),
      resolveExportPlan: async (request: { includeOutOfScope?: boolean }) => {
        requests.push(request)
        if (failResolve) return { ok: false, error: 'selection-failed' }
        const included = request.includeOutOfScope ? 6 + outOfScope : 6
        return {
          ok: true,
          plan: {
            id: 'plan-1', fingerprint: 'abc', expiresAt: Date.now() + 1000,
            snapshot: { chainedMaxRowId: 1, loggedMaxRowId: 1, takenAt: 1_700_000_000_000 },
            scopeFile: null, scopeFileState: 'none',
            scopeSnapshot: { targets: ['10.0.0.0/24'], excludeTargets: [], personalDomains: [] },
            capabilities: { snapshot: true, boundedSubset: false, scopeMasking: 'optional', piiScrubbing: false, attachments: true },
            request: { ...request, format: 'bundle', subset: { kind: 'all' }, scopeOnly: false, scrubPii: false, includeOutOfScope: request.includeOutOfScope === true },
            counts: {
              examined: 6 + outOfScope, included, inScope: 6, outOfScope,
              includedOutOfScope: request.includeOutOfScope ? outOfScope : 0, deliveredByDecision: 0,
              unanswered: 0, operatorExcluded: 0, cleared: 0, reclassified: 0, redacted: 0,
              attachmentsIncluded: 0, attachmentsMissing: 0, attachmentsUnattributed: 0, unsupported: 0
            }
          }
        }
      },
      executeExportPlan: async () => {
        executeCalls++
        return { ok: false, error: 'not-used' }
      }
    }
  }
}

const open = (): void => { fireEvent.click(screen.getByLabelText('Export')) }
describe('ExportMenu: include out-of-scope rows this time', () => {
  beforeEach(() => { installBridge() })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('leaves out-of-scope rows out by default', async () => {
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    const box = await screen.findByLabelText('Include this time') as HTMLInputElement
    expect(box.checked).toBe(false)
    expect(requests[0]).toMatchObject({ includeOutOfScope: false })
  })

  it('ticking asks for a new plan with includeOutOfScope: true, and the row and checkbox stay', async () => {
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    fireEvent.click(await screen.findByLabelText('Include this time'))
    await waitFor(() => expect(requests.at(-1)).toMatchObject({ includeOutOfScope: true }))
    const box = await screen.findByLabelText('Include this time') as HTMLInputElement
    expect(box.checked).toBe(true)
    // The Out of scope number is the same with the box ticked.
    expect(screen.getByTestId('export-inclusion').textContent).toMatch(/Out of scope.*2/)
    expect(screen.getByTestId('export-inclusion').textContent).toMatch(/In scope\s*6/)
    fireEvent.click(box)
    await waitFor(() => expect(requests.at(-1)).toMatchObject({ includeOutOfScope: false }))
    expect((await screen.findByLabelText('Include this time') as HTMLInputElement).checked).toBe(false)
  })

  it('shows neither the row nor the checkbox when nothing is out of scope', async () => {
    installBridge(0)
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    await screen.findByTestId('export-inclusion')
    expect(screen.queryByLabelText('Include this time')).toBeNull()
    expect(screen.getByTestId('export-inclusion').textContent).not.toMatch(/Out of scope/)
  })

  it('shows preview failure and cannot execute an unreviewed export', async () => {
    installBridge(2, true)
    render(<I18nProvider><ExportMenu /></I18nProvider>)
    open()
    expect((await screen.findByRole('alert')).textContent).toContain('selection-failed')
    expect(screen.queryByTestId('export-confirm')).toBeNull()
    expect(executeCalls).toBe(0)
  })
})
