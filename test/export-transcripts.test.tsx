// @vitest-environment jsdom
// Spec 080: the export dialog's AI transcript section, on a mocked bridge.
// What it asserts is what the operator sees and what reaches main: closed and
// unloaded by default, nothing ticked, and approval only as a request to main
// with the digests the preview showed.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExportTranscripts } from '../src/renderer/src/components/ExportTranscripts'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import type { RawTranscriptPreview, RawTranscriptApprovalResult } from '../src/preload/api-contract'

const SESSION = '11111111-2222-3333-4444-555555555555'
const PREVIEW: RawTranscriptPreview = {
  ok: true, policyVersion: '0123456789ab',
  sessions: [
    { path: `agent-transcripts/claude-code-${SESSION}.jsonl`, sessionId: SESSION, agentKind: 'claude-code', status: 'available', withheldRows: 0, sourceBytes: 90,
      bytes: 80, sha256: 'a'.repeat(64), lines: 2, changedLines: 1, replacements: { denylist: 1 }, content: '{"message":"[REDACTED:denylist]"}\n{"message":"ok"}\n' },
    { path: 'agent-transcripts/codex-other.jsonl', sessionId: 'other', agentKind: 'codex', status: 'withheld-rows', withheldRows: 2, sourceBytes: 40 },
    { path: 'agent-transcripts/codex-bin.jsonl', sessionId: 'bin', agentKind: 'codex', status: 'not-text', withheldRows: 0, sourceBytes: 4 }
  ]
}

function Harness({ planId = 'plan-1' }: { planId?: string }): JSX.Element {
  const { t, locale } = useI18n()
  return <ExportTranscripts planId={planId} locale={locale} disabled={false} t={t} />
}

function install(preview: () => Promise<RawTranscriptPreview>, approve: (input: unknown) => Promise<RawTranscriptApprovalResult>) {
  const api = { rawTranscriptPreview: vi.fn(preview), approveRawTranscripts: vi.fn(approve), withdrawRawTranscripts: vi.fn(async () => true) }
  ;(window as unknown as { redlog: unknown }).redlog = { data: api }
  return api
}

function mount(): void {
  localStorage.setItem('redlog-locale', 'en')
  render(<I18nProvider><Harness /></I18nProvider>)
}

afterEach(() => { cleanup(); localStorage.clear() })

describe('the export dialog\'s AI transcripts (Spec 080)', () => {
  it('is closed and loads nothing until the operator opens it', () => {
    const api = install(async () => PREVIEW, async () => ({ ok: false, error: 'canceled' }))
    mount()
    const toggle = screen.getByTestId('export-transcripts-toggle')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(api.rawTranscriptPreview).not.toHaveBeenCalled()
  })

  it('shows loading, then each session unticked, with its counts, and a withheld one it cannot tick', async () => {
    let answer: (v: RawTranscriptPreview) => void = () => {}
    install(() => new Promise((r) => { answer = r }), async () => ({ ok: false, error: 'canceled' }))
    mount()
    fireEvent.click(screen.getByTestId('export-transcripts-toggle'))
    expect(screen.getByRole('status').textContent).toContain('Loading AI transcripts')
    answer(PREVIEW)
    const rows = await screen.findAllByTestId('export-transcript-session')
    expect(rows).toHaveLength(3)
    const first = within(rows[0]).getByRole('checkbox')
    expect((first as HTMLInputElement).checked).toBe(false)
    expect((first as HTMLButtonElement).disabled).toBe(false)
    expect(rows[0].textContent).toContain('2 line(s), 1 changed by masking, 80 bytes')
    expect(rows[0].textContent).toContain('Masking replaced denylist 1')
    expect((within(rows[1]).getByRole('checkbox') as HTMLButtonElement).disabled).toBe(true)
    expect(rows[1].textContent).toContain('This export leaves 2 event(s) out, so no AI transcript can go with it')
    expect((within(rows[2]).getByRole('checkbox') as HTMLButtonElement).disabled).toBe(true)
    expect(rows[2].textContent).toContain('Not UTF-8 text')
    expect((screen.getByTestId('export-transcripts-approve') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the masked text the bundle would carry', async () => {
    install(async () => PREVIEW, async () => ({ ok: false, error: 'canceled' }))
    mount()
    fireEvent.click(screen.getByTestId('export-transcripts-toggle'))
    const rows = await screen.findAllByTestId('export-transcript-session')
    fireEvent.click(within(rows[0]).getByTestId('export-transcript-show'))
    expect(within(rows[0]).getByTestId('export-transcript-content').textContent).toBe(PREVIEW.ok ? PREVIEW.sessions[0].content : '')
  })

  it('says when there are no transcripts, and when the preview failed, with a retry', async () => {
    const api = install(async () => ({ ok: true, policyVersion: 'x', sessions: [] }), async () => ({ ok: false, error: 'canceled' }))
    mount()
    fireEvent.click(screen.getByTestId('export-transcripts-toggle'))
    expect((await screen.findByTestId('export-transcripts-empty')).textContent).toContain('This export has no AI transcripts.')
    cleanup()
    api.rawTranscriptPreview.mockImplementationOnce(async () => ({ ok: false, error: 'boom' })).mockImplementationOnce(async () => PREVIEW)
    render(<I18nProvider><Harness /></I18nProvider>)
    fireEvent.click(screen.getByTestId('export-transcripts-toggle'))
    const error = await screen.findByTestId('export-transcripts-error')
    expect(error.textContent).toContain('AI transcripts could not be loaded.')
    fireEvent.click(within(error).getByRole('button', { name: 'Retry' }))
    expect(await screen.findAllByTestId('export-transcript-session')).toHaveLength(3)
  })

  it('asks main with the previewed digest only, and moves focus to Withdraw once main approved', async () => {
    const api = install(async () => PREVIEW, async () => ({ ok: true, approvalId: 'row-1', exportId: 'x-1', files: [{ path: 'p', sha256: 'a'.repeat(64) }] }))
    mount()
    fireEvent.click(screen.getByTestId('export-transcripts-toggle'))
    const rows = await screen.findAllByTestId('export-transcript-session')
    fireEvent.click(within(rows[0]).getByRole('checkbox'))
    const approve = screen.getByTestId('export-transcripts-approve')
    expect(approve.textContent).toContain('Approve 1 for this export')
    fireEvent.click(approve)
    await waitFor(() => expect(screen.getByTestId('export-transcripts-approved').textContent).toContain('1 session(s) go out with this export'))
    expect(api.approveRawTranscripts).toHaveBeenCalledWith({ planId: 'plan-1', files: [{ path: PREVIEW.ok ? PREVIEW.sessions[0].path : '', sha256: 'a'.repeat(64) }], locale: 'en' })
    expect(document.activeElement).toBe(screen.getByTestId('export-transcripts-withdraw'))
    expect((within(rows[0]).getByRole('checkbox') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByTestId('export-transcripts-withdraw'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('export-transcripts-approve')))
    expect(api.withdrawRawTranscripts).toHaveBeenCalledWith('plan-1')
  })

  // The failure seen on macOS and Windows CI: focus was on <body>. The status
  // and Withdraw land in one commit; the focus moved in a passive effect, one
  // scheduler task later, and waitFor's own setTimeout(0) can run first. Read
  // the focus at the moment the status is inserted, so the order is not luck.
  it('has Withdraw focused in the same commit that shows the approval', async () => {
    install(async () => PREVIEW, async () => ({ ok: true, approvalId: 'row-1', exportId: 'x-1', files: [{ path: 'p', sha256: 'a'.repeat(64) }] }))
    mount()
    fireEvent.click(screen.getByTestId('export-transcripts-toggle'))
    const rows = await screen.findAllByTestId('export-transcript-session')
    fireEvent.click(within(rows[0]).getByRole('checkbox'))
    let focusAtInsert: string | null | undefined
    const seen = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-testid="export-transcripts-approved"]')) return
        focusAtInsert = (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? document.activeElement?.tagName
        observer.disconnect()
        resolve()
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
    fireEvent.click(screen.getByTestId('export-transcripts-approve'))
    await seen
    expect(focusAtInsert).toBe('export-transcripts-withdraw')
  })

  it('leaves nothing approved when the operator cancels main\'s dialog, and says why when main refused', async () => {
    const api = install(async () => PREVIEW, async () => ({ ok: false, error: 'canceled' }))
    mount()
    fireEvent.click(screen.getByTestId('export-transcripts-toggle'))
    const rows = await screen.findAllByTestId('export-transcript-session')
    fireEvent.click(within(rows[0]).getByRole('checkbox'))
    fireEvent.click(screen.getByTestId('export-transcripts-approve'))
    await waitFor(() => expect(api.approveRawTranscripts).toHaveBeenCalledTimes(1))
    await waitFor(() => expect((screen.getByTestId('export-transcripts-approve') as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByTestId('export-transcripts-approved')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    api.approveRawTranscripts.mockImplementationOnce(async () => ({ ok: false, error: 'raw-transcripts-changed' }))
    fireEvent.click(screen.getByTestId('export-transcripts-approve'))
    expect((await screen.findByTestId('export-transcripts-approve-error')).textContent).toContain('A transcript changed after this preview.')
    api.approveRawTranscripts.mockImplementationOnce(async () => ({ ok: false, error: 'raw-transcripts-withheld' }))
    fireEvent.click(screen.getByTestId('export-transcripts-approve'))
    await waitFor(() => expect(screen.getByTestId('export-transcripts-approve-error').textContent).toContain('This export leaves events out'))
    expect(screen.getByTestId('export-transcripts-approve-error').textContent).not.toContain('Load again')
  })

  it('withdraws an approval when the dialog closes without exporting', async () => {
    const api = install(async () => PREVIEW, async () => ({ ok: true, approvalId: 'row-1', exportId: 'x-1', files: [{ path: 'p', sha256: 'a'.repeat(64) }] }))
    mount()
    fireEvent.click(screen.getByTestId('export-transcripts-toggle'))
    const rows = await screen.findAllByTestId('export-transcript-session')
    fireEvent.click(within(rows[0]).getByRole('checkbox'))
    fireEvent.click(screen.getByTestId('export-transcripts-approve'))
    await screen.findByTestId('export-transcripts-approved')
    cleanup()
    expect(api.withdrawRawTranscripts).toHaveBeenCalledWith('plan-1')
  })
})
