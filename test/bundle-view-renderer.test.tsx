// @vitest-environment jsdom
//
// C3.2(a) PR B2c: the renderer's bundle-view screens. The import dialog, the
// banner worded as #315 "Verdict wording" says, the Timeline's stub rows, the
// flagged-value marker and Targets' notice. Synthetic bridge answers; every
// bundle string is rendered as text, never as HTML.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ImportBundleModal } from '../src/renderer/src/components/ImportBundleModal'
import { BundleViewBanner, GateBreachedBanner, InexactMarker, TargetsNotInView } from '../src/renderer/src/components/BundleViewBanner'
import { GATE_BREACHED_EVENT } from '../src/core/gate-refusal'
import { BundleViewProvider, InBundleView } from '../src/renderer/src/lib/bundleView'
import { TimelineEventLog } from '../src/renderer/src/components/timeline/TimelineEventLog'
import { makeEvent } from './helpers/timeline-bridge'
import type { BundleViewInfo } from '../src/main/ipc/bundle-view'
import type { ViewSummary } from '../src/core/bundle-import/view-summary'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const FP = 'ab'.repeat(32)
const HOSTILE = '<img src=x onerror=alert(1)>'

function summary(extra: Partial<ViewSummary> = {}): ViewSummary {
  return { v: 2, completedAt: Date.UTC(2026, 11, 20, 8, 30), category: 'verified', signers: [{ fingerprint: FP, operatorId: HOSTILE }], signersMore: 0,
    keyChanges: [], keyChangesMore: 0, rows: 10, stubs: 0, loggedWithheld: 0, inexact: 0, ...extra }
}

function bridge(over: Record<string, unknown> = {}, info: BundleViewInfo | null = { id: 'v1', summary: summary() }) {
  const api = {
    project: { active: vi.fn(async () => ({ id: 'live', name: 'Client A', createdAt: 1, readOnly: false })) },
    bundleView: {
      pickAndImport: vi.fn(async () => ({ ok: true, id: 'abc', category: 'verified', rows: 1, inexact: 0 })),
      cancel: vi.fn(async () => ({ ok: true })),
      open: vi.fn(async () => ({ ok: true, id: 'abc' })),
      close: vi.fn(async () => ({ ok: true })),
      info: vi.fn(async () => info),
      withheld: vi.fn(async () => ({ stubs: [], total: 0 })),
      inexact: vi.fn(async () => ({})),
      onProgress: vi.fn(() => () => {}),
      ...over,
    },
  }
  ;(window as unknown as { redlog: unknown }).redlog = api
  return api
}

describe('the import dialog', () => {
  const draw = (onOpened = vi.fn()) => render(<I18nProvider><ImportBundleModal open onClose={vi.fn()} onOpened={onOpened} /></I18nProvider>)

  it('says recording stops and which open project closes, before anything starts', async () => {
    const api = bridge()
    draw()
    await waitFor(() => expect(screen.getByTestId('import-bundle-notice').textContent).toBe('Recording stops while you view this bundle. The open project Client A closes, and records that it stopped.'))
    expect(api.bundleView.pickAndImport).not.toHaveBeenCalled()
  })

  it('with no live project, says only that recording stops', async () => {
    const api = bridge()
    api.project.active.mockResolvedValue(null as never)
    draw()
    await waitFor(() => expect(api.project.active).toHaveBeenCalled())
    expect(screen.getByTestId('import-bundle-notice').textContent).toBe('Recording stops while you view this bundle.')
  })

  it('imports, opens the view and hands the opened project on', async () => {
    const api = bridge()
    const onOpened = vi.fn()
    draw(onOpened)
    api.project.active.mockResolvedValue({ id: 'view-abc', name: 'Bundle view', createdAt: 1, readOnly: true })
    fireEvent.click(screen.getByTestId('import-bundle-pick'))
    await waitFor(() => expect(onOpened).toHaveBeenCalledWith({ id: 'view-abc', name: 'Bundle view', readOnly: true }))
    expect(api.bundleView.open).toHaveBeenCalledWith('abc')
    expect(api.bundleView.pickAndImport).toHaveBeenCalledWith('folder')
  })

  it('offers a .redlog file beside the folder', async () => {
    const api = bridge()
    draw()
    fireEvent.click(screen.getByRole('button', { name: 'Choose .redlog file' }))
    await waitFor(() => expect(api.bundleView.open).toHaveBeenCalledWith('abc'))
    expect(api.bundleView.pickAndImport).toHaveBeenCalledWith('file')
  })

  it('a refusal names its stage and shows the detail as text', async () => {
    bridge({ pickAndImport: vi.fn(async () => ({ ok: false, error: 'refused', stage: 'verify', reason: 'verify-failed', detail: `failed (exit 1): ${HOSTILE}` })) })
    draw()
    fireEvent.click(screen.getByTestId('import-bundle-pick'))
    const refused = await screen.findByTestId('import-bundle-refused')
    expect(refused.dataset.reason).toBe('verify-failed')
    expect(refused.textContent).toContain('Refused at verification')
    expect(screen.getByTestId('import-bundle-detail').textContent).toBe(`failed (exit 1): ${HOSTILE}`)
    expect(document.querySelector('img')).toBeNull()
  })

  it('an open refusal shows its problem lines as text; nothing opens', async () => {
    const onOpened = vi.fn()
    bridge({ open: vi.fn(async () => ({ ok: false, error: 'mixed-engagements', problems: [HOSTILE] })) })
    draw(onOpened)
    fireEvent.click(screen.getByTestId('import-bundle-pick'))
    const refused = await screen.findByTestId('import-bundle-open-refused')
    expect(refused.textContent).toContain('more than one engagement')
    expect(refused.textContent).toContain(HOSTILE)
    expect(document.querySelector('img')).toBeNull()
    expect(onOpened).not.toHaveBeenCalled()
  })

  it.each([
    ['a cancelled import', { pickAndImport: vi.fn(async () => ({ ok: false, error: 'cancelled' })) }, 'import-bundle-cancelled'],
    ['any other failure, said without detail', { pickAndImport: vi.fn(async () => ({ ok: false, error: 'import-failed' })) }, 'import-bundle-failed'],
    ['a rejected call (the gate refused it)', { pickAndImport: vi.fn(async () => { throw new Error('view-read-only') }) }, 'import-bundle-failed'],
  ])('%s', async (_label, over, testId) => {
    bridge(over)
    draw()
    fireEvent.click(screen.getByTestId('import-bundle-pick'))
    expect(await screen.findByTestId(testId)).toBeTruthy()
  })

  it('a folder not picked returns to the start', async () => {
    const api = bridge({ pickAndImport: vi.fn(async () => ({ ok: false, error: 'not-picked' })) })
    draw()
    fireEvent.click(screen.getByTestId('import-bundle-pick'))
    await waitFor(() => expect(api.bundleView.pickAndImport).toHaveBeenCalled())
    expect(screen.getByTestId('import-bundle-pick').textContent).toBe('Choose folder')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the banner', () => {
  const draw = (onClose = vi.fn()) => render(<I18nProvider><BundleViewProvider projectId="view-v1"><BundleViewBanner onClose={onClose} /></BundleViewProvider></I18nProvider>)

  it('verified: the spec\'s wording, when it was verified, and each key fingerprint first', async () => {
    bridge({ withheld: vi.fn(async () => ({ stubs: [], total: 3 })) })
    draw()
    const verdict = await screen.findByTestId('bundle-view-verdict')
    expect(verdict.textContent).toBe('Consistent with the keys this bundle carries. It does not prove who wrote it. Compare these fingerprints out of band.')
    expect(screen.getByTestId('bundle-view-meta').textContent).toMatch(/^Verified at import, 2026-12-20/)
    expect(screen.getByTestId('bundle-view-withheld').textContent).toBe('Rows withheld by the exporter: 3')
    fireEvent.click(screen.getByTestId('bundle-view-keys-toggle'))
    const signer = screen.getByTestId('bundle-view-signers').querySelector('li')!
    expect(signer.textContent).toBe(`sha256:${FP}operator id claimed by the bundle: ${HOSTILE}`)
    expect(document.querySelector('img')).toBeNull()
  })

  it('logged rows withheld leave no stub: the banner counts them from the verified manifest, apart from the stubs', async () => {
    bridge({}, { id: 'v1', summary: summary({ stubs: 0, loggedWithheld: 4 }) })
    draw()
    await screen.findByTestId('bundle-view-verdict')
    expect(screen.queryByTestId('bundle-view-withheld')).toBeNull()
    expect(screen.getByTestId('bundle-view-withheld-logged').textContent).toBe('Logged rows withheld by the exporter, not in this bundle: 4')
  })

  it('no logged row withheld: nothing extra', async () => {
    bridge()
    draw()
    await screen.findByTestId('bundle-view-verdict')
    expect(screen.queryByTestId('bundle-view-withheld-logged')).toBeNull()
  })

  it('not signed: the warning, and no keys to show', async () => {
    bridge({}, { id: 'v1', summary: summary({ category: 'notAuthenticated', signers: [] }) })
    draw()
    expect((await screen.findByTestId('bundle-view-verdict')).textContent).toBe('Not signed: anyone could have written or changed this bundle.')
    expect(screen.queryByTestId('bundle-view-keys-toggle')).toBeNull()
  })

  it('an unendorsed key change: both fingerprints, and that the old key did not endorse the new one', async () => {
    const old = 'cd'.repeat(32)
    bridge({}, { id: 'v1', summary: summary({ category: 'keyChangeUnendorsed', keyChanges: [{ operatorId: 'op', previous: old, next: FP, endorsed: false }] }) })
    draw()
    await screen.findByTestId('bundle-view-verdict')
    fireEvent.click(screen.getByTestId('bundle-view-keys-toggle'))
    const change = screen.getByTestId('bundle-view-key-changes').textContent!
    expect(change).toContain(`Old key sha256:${old}`)
    expect(change).toContain(`New key sha256:${FP}`)
    expect(change).toContain('The new key is not endorsed by the old one.')
  })

  it('a view imported before keys were recorded says so', async () => {
    bridge({}, { id: 'v1', summary: summary({ v: 1, signers: [] }) })
    draw()
    expect(await screen.findByTestId('bundle-view-keys-unrecorded')).toBeTruthy()
  })

  it('Close view asks once', async () => {
    bridge()
    const onClose = vi.fn(() => new Promise<boolean>(() => {}))
    draw(onClose)
    fireEvent.click(await screen.findByTestId('bundle-view-close'))
    fireEvent.click(screen.getByTestId('bundle-view-close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a close that failed (or threw) leaves Close view usable again (#463 review)', async () => {
    bridge()
    const onClose = vi.fn(async () => false).mockImplementationOnce(async () => false).mockImplementationOnce(async () => { throw new Error('x') })
    draw(onClose)
    const button = await screen.findByTestId('bundle-view-close')
    fireEvent.click(button)
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2))
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  })

  it('outside a view: no banner, and Targets renders as it always has', async () => {
    const api = bridge({}, null)
    render(<I18nProvider><BundleViewProvider projectId="p1"><BundleViewBanner onClose={vi.fn()} /><InBundleView view={<TargetsNotInView />}><p>targets</p></InBundleView></BundleViewProvider></I18nProvider>)
    await waitFor(() => expect(api.bundleView.info).toHaveBeenCalled())
    expect(screen.queryByTestId('bundle-view-banner')).toBeNull()
    expect(screen.getByText('targets')).toBeTruthy()
    expect(api.bundleView.withheld).not.toHaveBeenCalled()
  })

  it('in a view, Targets says it is not available', async () => {
    bridge()
    render(<I18nProvider><BundleViewProvider projectId="view-v1"><InBundleView view={<TargetsNotInView />}><p>targets</p></InBundleView></BundleViewProvider></I18nProvider>)
    expect(await screen.findByTestId('targets-not-in-view')).toBeTruthy()
    expect(screen.queryByText('targets')).toBeNull()
  })
})

describe('the marks', () => {
  it('a stub shows as withheld by the exporter, right after the row it follows', async () => {
    bridge({ withheld: vi.fn(async () => ({ total: 1, stubs: [{ line: 2, id: 's1', after: 'e1', reason: HOSTILE }] })) })
    const events = [makeEvent('e1', 1000), makeEvent('e2', 2000)]
    function Log(): JSX.Element {
      return <TimelineEventLog events={events} selectedId={null} detailOpen={false} pluginTypes={[]} showOperator={false}
        operatorLabel={(id) => id} titleOf={(e) => `row ${e.id}`} amendSuffix={() => ''} amendCountOf={() => undefined}
        onSelect={vi.fn()} onOpen={vi.fn()} t={(k, v) => `${k}:${v?.reason ?? ''}`}
        withheldAfter={new Map([['e1', [{ line: 2, id: 's1', after: 'e1', reason: HOSTILE }]]])} />
    }
    render(<I18nProvider><Log /></I18nProvider>)
    const row = screen.getByTestId('timeline-withheld')
    expect(row.textContent).toBe(`bundleView.withheldRow:${HOSTILE}`)
    const text = document.body.textContent!
    expect(text.indexOf('row e1')).toBeLessThan(text.indexOf('bundleView.withheldRow'))
    expect(text.indexOf('bundleView.withheldRow')).toBeLessThan(text.indexOf('row e2'))
    expect(document.querySelector('img')).toBeNull()
  })

  it('a flagged row carries its marker; nothing outside a view', async () => {
    const api = bridge({ inexact: vi.fn(async () => ({ e1: ['integer-beyond-2^53', 'lone-surrogate'] })) })
    render(<I18nProvider><BundleViewProvider projectId="view-v1"><InexactMarker eventId="e1" /></BundleViewProvider></I18nProvider>)
    const marker = await screen.findByTestId('bundle-view-inexact-marker')
    expect(marker.textContent).toContain('A number in this event was rounded when it was captured.')
    expect(marker.textContent).toContain('not valid Unicode')
    cleanup()
    api.bundleView.info.mockResolvedValue(null)
    api.bundleView.inexact.mockClear()
    render(<I18nProvider><BundleViewProvider projectId="p1"><InexactMarker eventId="e1" /></BundleViewProvider></I18nProvider>)
    await waitFor(() => expect(api.bundleView.info).toHaveBeenCalledTimes(2))
    expect(api.bundleView.inexact).not.toHaveBeenCalled()
    expect(screen.queryByTestId('bundle-view-inexact-marker')).toBeNull()
  })
})

describe('a gate breach in a view (#463 review)', () => {
  it('nothing until the preload announces it; then an alert that says to quit, and Quit calls app:quit', async () => {
    const quit = vi.fn()
    ;(window as unknown as { redlog: unknown }).redlog = { app: { quit } }
    render(<I18nProvider><GateBreachedBanner /></I18nProvider>)
    expect(screen.queryByTestId('gate-breached-banner')).toBeNull()
    window.dispatchEvent(new Event(GATE_BREACHED_EVENT))
    const banner = await screen.findByTestId('gate-breached-banner')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.textContent).toContain('Security check failed')
    expect(banner.textContent).toContain('Quit RedLog and open it again.')
    fireEvent.click(screen.getByTestId('gate-breached-quit'))
    expect(quit).toHaveBeenCalledOnce()
  })
})
