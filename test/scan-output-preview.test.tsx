// @vitest-environment jsdom
// #176: the attached-file inspector shows an Nmap, ffuf or nuclei file as the
// tool's own rows, and says plainly what it did not show or could not read.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { EvidenceFileDetail } from '../src/renderer/src/components/TimelineEventDetails'
import { I18nProvider } from '../src/renderer/src/i18n'
import { parseScanOutput, type ScanArtifactPreview } from '../src/core/scan-preview'

const ARTIFACT = {
  subtype: 'artifact_added', source: 'terminal', path: '/work/acme/scans/web.xml',
  stored: 'artifacts/0123456789ab-web.xml', sha256: 'ab'.repeat(32), size: 3125, mtime: 1
}
const fixture = (name: string): ScanArtifactPreview['preview'] => {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'scan-output', name), 'utf8')
  return parseScanOutput(text, Buffer.byteLength(text), Buffer.byteLength(text))!
}

const scanPreview = vi.fn()
const draw = (onOpenEvent?: (id: string) => void): void => {
  render(<I18nProvider><EvidenceFileDetail data={ARTIFACT} projectId="eng" eventId="a1" onOpenEvent={onOpenEvent} /></I18nProvider>)
}

describe('scan output preview', () => {
  beforeEach(() => {
    scanPreview.mockReset()
    localStorage.setItem('redlog-locale', 'en')
    ;(window as unknown as { redlog: unknown }).redlog = { artifacts: { reveal: vi.fn() }, content: { scanPreview } }
  })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('lists the Nmap rows with their headers, and the command that names the file', async () => {
    scanPreview.mockResolvedValue({ ok: true, value: {
      preview: fixture('nmap-sv.xml'),
      namedBy: [{ eventId: 'c1', flag: '-oA', command: 'nmap -sV -oA scans/web 192.0.2.10' }]
    } })
    const open = vi.fn()
    draw(open)
    const table = await screen.findByTestId('scan-preview-table')
    expect(scanPreview).toHaveBeenCalledWith({ projectId: 'eng', eventId: 'a1' })
    expect([...table.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['Host', 'Port', 'Protocol', 'State', 'Service', 'Version'])
    expect(table.querySelectorAll('tbody tr')).toHaveLength(6)
    expect(table.textContent).toContain('OpenSSH 9.6p1')
    // A long cell is cut on screen only: the whole value is its text and its title.
    const version = [...table.querySelectorAll('td span')].find((el) => el.textContent?.startsWith('OpenSSH'))!
    expect(version.textContent).toBe('OpenSSH 9.6p1 Ubuntu 3ubuntu13.5 Ubuntu Linux; protocol 2.0')
    expect(version.getAttribute('title')).toBe(version.textContent)
    expect(version.className).toContain('truncate')
    expect(screen.getByTestId('scan-preview-status').textContent).toBe('6 rows')
    expect(screen.getByTestId('scan-preview-named-by').textContent).toContain('Named as output with -oA by')
    fireEvent.click(screen.getByRole('button', { name: 'nmap -sV -oA scans/web 192.0.2.10' }))
    expect(open).toHaveBeenCalledWith('c1')
  })

  it('says how many rows are not shown, what was not read, and what could not be read', async () => {
    const base = fixture('nuclei.jsonl')
    scanPreview.mockResolvedValue({ ok: true, value: { namedBy: [], preview: {
      ...base, rows: base.rows.slice(0, 2), total: 1234, unreadable: 3, incomplete: true,
      readBytes: 16 * 1024 * 1024, fileBytes: 40 * 1024 * 1024
    } } })
    draw()
    await screen.findByTestId('scan-preview-table')
    expect(screen.getByText('First 2 of 1234 rows')).toBeTruthy()
    expect(screen.getByTestId('scan-preview-more').textContent).toBe('1232 more rows are in the file and not shown here')
    expect(screen.getByTestId('scan-preview-unread').textContent).toMatch(/^Only the first 16(\.0)? MB of 40(\.0)? MB was read/)
    expect(screen.getByTestId('scan-preview-unreadable').textContent).toBe('3 records in the file could not be read')
    // The unread note already says the file was cut; the incomplete note would repeat it.
    expect(screen.queryByTestId('scan-preview-incomplete')).toBeNull()
    expect([...screen.getByTestId('scan-preview-table').querySelectorAll('th')].map((th) => th.textContent)).toEqual(['Template', 'Matched at', 'Template severity'])
  })

  it('says a cut file is incomplete', async () => {
    scanPreview.mockResolvedValue({ ok: true, value: { namedBy: [], preview: fixture('ffuf-truncated.json') } })
    draw()
    expect((await screen.findByTestId('scan-preview-incomplete')).textContent).toBe('The file ends inside a record. Only complete records are listed.')
  })

  it('says an empty run lists nothing, without an empty table', async () => {
    scanPreview.mockResolvedValue({ ok: true, value: { namedBy: [], preview: fixture('ffuf-empty.json') } })
    draw()
    expect((await screen.findByTestId('scan-preview-empty')).textContent).toBe('The file lists no results')
    expect(screen.queryByTestId('scan-preview-table')).toBeNull()
  })

  it('draws nothing for a file no supported tool wrote', async () => {
    scanPreview.mockResolvedValue({ ok: true, value: null })
    draw()
    await waitFor(() => expect(scanPreview).toHaveBeenCalled())
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByTestId('scan-preview')).toBeNull()
    expect(screen.queryByTestId('scan-preview-error')).toBeNull()
    expect(screen.getByTestId('evidence-file-detail')).toBeTruthy()
  })

  it('says why the copy could not be read and retries', async () => {
    scanPreview.mockResolvedValueOnce({ ok: false, status: 'changed', message: 'x' })
    scanPreview.mockResolvedValueOnce({ ok: true, value: { namedBy: [], preview: fixture('nmap-sv.xml') } })
    draw()
    const alert = await screen.findByTestId('scan-preview-error')
    expect(alert.textContent).toContain('The saved copy could not be read. Content changed; reopen the source')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('scan-preview-table')).toBeTruthy()
  })

  it('shows nothing for a quick read and says it is reading after 300 ms', async () => {
    vi.useFakeTimers()
    scanPreview.mockReturnValue(new Promise(() => {}))
    draw()
    expect(screen.queryByTestId('scan-preview-loading')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(350) })
    expect(screen.getByTestId('scan-preview-loading').textContent).toBe('Reading the saved copy')
  })

  it('renders hostile cell text as text', async () => {
    scanPreview.mockResolvedValue({ ok: true, value: { namedBy: [], preview: fixture('nmap-hostile.xml') } })
    draw()
    const table = await screen.findByTestId('scan-preview-table')
    expect(table.querySelector('script')).toBeNull()
    expect(table.textContent).toContain('<script>alert(1)</script>')
  })

  it('does not ask for a preview without a project and event', () => {
    render(<I18nProvider><EvidenceFileDetail data={ARTIFACT} /></I18nProvider>)
    expect(scanPreview).not.toHaveBeenCalled()
  })
})
