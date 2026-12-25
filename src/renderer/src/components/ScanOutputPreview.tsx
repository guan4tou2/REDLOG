// #176 with #5: what an attached Nmap, ffuf or nuclei output file says, as
// rows of the tool's own fields. Read from RedLog's verified copy in the main
// process (content:scanPreview); nothing here is stored. Values are plain
// text: no colour by state, status or severity, because none of them is
// RedLog's judgement.

import { useEffect, useState } from 'react'
import { useI18n } from '../i18n'
import { Button } from './Button'
import { formatBytes } from './HttpDetail'
import { useReadState } from '../lib/readState'
import type { ScanArtifactPreview, ScanFormat } from '../../../core/scan-preview'

const FORMAT_KEY: Record<ScanFormat, string> = {
  'nmap-xml': 'scanPreview.format.nmap',
  'ffuf-json': 'scanPreview.format.ffuf',
  'nuclei-jsonl': 'scanPreview.format.nucleiJsonl',
  'nuclei-json': 'scanPreview.format.nucleiJson'
}

// One line per row. A cell wider than this is shown with an ellipsis; its full
// text stays in the DOM (read by assistive tech) and in its title. This caps a
// table cell, not a page, so it is a style rather than a max-w class.
const CELL_STYLE = { maxWidth: '32ch' } as const

const STATUS_KEYS = new Set(['changed', 'denied', 'failed', 'missing', 'not-captured', 'unsupported'])

/** Says "reading" only once a read has taken longer than 300 ms (§4). */
function useLate(active: boolean): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!active) { setLate(false); return }
    const timer = setTimeout(() => setLate(true), 300)
    return () => clearTimeout(timer)
  }, [active])
  return late
}

export function ScanOutputPreview({ projectId, eventId, onOpenEvent }: {
  projectId: string
  eventId: string
  /** Select a command row named in the preview. */
  onOpenEvent?: (eventId: string) => void
}): JSX.Element | null {
  const { t } = useI18n()
  const read = useReadState<ScanArtifactPreview | null>(async () => {
    const r = await window.redlog.content.scanPreview({ projectId, eventId })
    if (!r.ok) throw new Error(r.status)
    return r.value
  }, true, [projectId, eventId])
  const late = useLate(read.state.phase === 'loading')

  if (read.state.phase === 'loading') {
    return late ? <p role="status" className="text-xs text-redlog-text-faint" data-testid="scan-preview-loading">{t('scanPreview.loading')}</p> : null
  }
  if (read.state.phase === 'failed') {
    const status = STATUS_KEYS.has(read.state.error) ? read.state.error : 'failed'
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-redlog-warn" data-testid="scan-preview-error">
        <span>{t('scanPreview.failed')} {t(`content.status.${status}`)}</span>
        <Button level="quiet" size="compact" onClick={read.retry}>{t('common.retry')}</Button>
      </div>
    )
  }
  const value = read.state.value
  if (!value) return null
  const { preview, namedBy } = value
  const shown = preview.rows.length
  const more = preview.total - shown
  const unread = preview.fileBytes - preview.readBytes

  return (
    <section className="space-y-1.5 scroll-mt-[calc(var(--timeline-detail-header-height,0px)+0.5rem)]" data-testid="scan-preview" data-format={preview.format} aria-label={t(FORMAT_KEY[preview.format])}>
      <h4 className="text-xs font-normal text-redlog-text-dim">{t(FORMAT_KEY[preview.format])}</h4>
      {namedBy.map((n) => (
        <p key={n.eventId} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-redlog-text-dim" data-testid="scan-preview-named-by">
          <span>{t('scanPreview.namedBy', { flag: n.flag })}</span>
          {onOpenEvent
            ? <Button level="quiet" size="compact" onClick={() => onOpenEvent(n.eventId)}>
                <span className="font-mono break-all text-left">{n.command}</span>
              </Button>
            : <span className="font-mono break-all text-redlog-text">{n.command}</span>}
        </p>
      ))}
      {preview.total === 0
        ? <p className="text-xs text-redlog-text-dim" data-testid="scan-preview-empty">{t('scanPreview.empty')}</p>
        : (
          <div className="max-h-80 overflow-auto rounded border border-redlog-border-subtle bg-redlog-bg scroll-mt-[calc(var(--timeline-detail-header-height,0px)+0.5rem)]" data-testid="scan-preview-box" tabIndex={0}
            aria-label={t('scanPreview.tableLabel', { format: t(FORMAT_KEY[preview.format]) })}>
            <table className="w-full border-collapse text-xs font-mono tabular-nums" data-testid="scan-preview-table">
              <thead className="sticky top-0 z-[1] bg-redlog-surface" data-testid="scan-preview-head">
                <tr>
                  {preview.columns.map((c) => (
                    <th key={c} scope="col" className="whitespace-nowrap px-2 py-1 text-left font-normal text-redlog-text-dim">{t(`scanPreview.column.${c}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row, i) => (
                  <tr key={i} className="border-t border-redlog-border-subtle">
                    {row.map((cell, j) => (
                      <td key={j} className="whitespace-nowrap px-2 py-0.5 text-redlog-text">
                        <span className="block truncate" style={CELL_STYLE} title={cell}>{cell}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      <div className="space-y-0.5 text-xs text-redlog-text-dim" data-testid="scan-preview-status">
        {preview.total > 0 && (
          <p>{more > 0 ? t('scanPreview.rowsShown', { shown, total: preview.total }) : t('scanPreview.rows', { total: preview.total })}</p>
        )}
        {more > 0 && <p data-testid="scan-preview-more">{t('scanPreview.more', { count: more })}</p>}
        {unread > 0 && (
          <p className="text-redlog-warn" data-testid="scan-preview-unread">
            {t('scanPreview.unread', { read: formatBytes(preview.readBytes), size: formatBytes(preview.fileBytes) })}
          </p>
        )}
        {preview.incomplete && unread <= 0 && <p className="text-redlog-warn" data-testid="scan-preview-incomplete">{t('scanPreview.incomplete')}</p>}
        {preview.unreadable > 0 && <p className="text-redlog-warn" data-testid="scan-preview-unreadable">{t('scanPreview.unreadable', { count: preview.unreadable })}</p>}
      </div>
    </section>
  )
}
