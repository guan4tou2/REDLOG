import { useEffect, useState } from 'react'
import type { ActivityPage, ActivityRequest, ActivitySummary } from '../../../core/activity-contract'
import type { ContentUnavailable } from '../../../core/content-contract'
import type { RedLogEvent } from '../../../core/db/events'
import { useI18n } from '../i18n'
import { eventTitle } from '../lib/eventTitle'
import { safeDisplay } from '../lib/evidenceText'
import { formatSize } from '../lib/time'
import { readActivitySources, sourceLabel } from './ActivityReader'
import { Button } from './Button'

const SOURCE_LIMIT = 2
const BYTE_LIMIT = 4096
const LINE_LIMIT = 6

type Part = { event: RedLogEvent; bytes?: number } & (
  | { status: ContentUnavailable | 'binary' | 'empty' | 'partial' }
  | { lines: string[]; more: boolean }
)
type PreviewState =
  | { phase: 'waiting' | 'loading' | 'failed' }
  | { phase: 'loaded'; parts: Part[] }

async function readPart(projectId: string, event: RedLogEvent, live: () => boolean): Promise<Part | null> {
  try {
    const listed = await window.redlog.content.list({ projectId, eventId: event.id })
    if (!live()) return null
    if (!listed.ok) return { event, status: listed.status }

    // Raw event metadata remains in the Reader. A shell result lists its
    // command beside its output; the output leads, so a missing capture shows.
    const fields = listed.value.filter(field => field.field !== 'event_data')
    const output = fields.filter(field => field.field !== 'command')
    const candidates = output.length ? output : fields
    const field = candidates.find(field => field.status === 'available' && field.format !== 'binary')
      ?? candidates.find(field => field.status === 'available')
      ?? candidates[0]
    if (!field) return null
    if (field.status !== 'available') return { event, status: field.status }
    if (field.format === 'binary') return { event, bytes: field.bytes, status: 'binary' }
    if (!field.ref) return { event, status: 'failed' }

    const reply = await window.redlog.content.read({ ref: field.ref, offset: 0, limit: BYTE_LIMIT })
    if (!reply.ok) return { event, status: reply.status }
    const { text, format, hasMore } = reply.value
    if (format === 'binary') return { event, bytes: field.bytes, status: 'binary' }
    if (!text && !hasMore) return { event, bytes: field.bytes, status: field.capture === 'partial' ? 'partial' : 'empty' }
    const lines = text.split(/\r\n|[\r\n]/)
    if (!hasMore && lines.at(-1) === '') lines.pop()
    return { event, bytes: field.bytes, lines: lines.slice(0, LINE_LIMIT).map(safeDisplay), more: hasMore || lines.length > LINE_LIMIT }
  } catch {
    return { event, status: 'failed' }
  }
}

export function ActivityPreview({ item, request, snapshot }: {
  item: ActivitySummary; request: ActivityRequest; snapshot: ActivityPage['snapshot']
}): JSX.Element | null {
  const { t } = useI18n()
  const [state, setState] = useState<PreviewState>({ phase: 'waiting' })
  const [attempt, setAttempt] = useState(0)
  const retry = (): void => setAttempt(n => n + 1)

  useEffect(() => {
    let live = true
    setState({ phase: 'waiting' })
    const timer = setTimeout(() => setState({ phase: 'loading' }), 300)
    const load = async (): Promise<void> => {
      try {
        const members = await readActivitySources(request, item, snapshot, SOURCE_LIMIT)
        if (!live) return
        const parts = await Promise.all(members.items.slice(0, SOURCE_LIMIT)
          .map(({ event }) => readPart(request.projectId, event, () => live)))
        if (live) setState({ phase: 'loaded', parts: parts.flatMap(part => part ? [part] : []) })
      } catch {
        if (live) setState({ phase: 'failed' })
      } finally {
        clearTimeout(timer)
      }
    }
    void load()
    return () => { live = false; clearTimeout(timer) }
    // ActivityResults remounts the list whenever the request changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item, snapshot, attempt])

  if (state.phase === 'waiting') return null
  const title = eventTitle(item.anchor, t)
  const parts = state.phase === 'loaded' ? state.parts.filter(part =>
    !('lines' in part && !part.more && part.lines.length === 1 && title.includes(part.lines[0].trim()))
  ) : []
  if (state.phase === 'loaded' && !parts.length) return null

  return <div data-testid="activity-preview" className="min-w-0 space-y-2 text-xs text-redlog-text-dim">
    {state.phase === 'loading' && <p role="status">{t('search.loading')}</p>}
    {state.phase === 'failed' && <div role="alert" className="flex items-center gap-2">
      {t('content.status.failed')}
      <Button type="button" level="quiet" size="compact" onClick={retry}>{t('common.retry')}</Button>
    </div>}
    {parts.map(part => <div key={part.event.id} data-testid="activity-preview-part" className="min-w-0 space-y-1">
      <div className="flex min-w-0 justify-between gap-2">
        <span className="truncate" title={sourceLabel(part.event, t)}>{sourceLabel(part.event, t)}</span>
        {part.bytes !== undefined && <span className="shrink-0 font-mono tabular-nums">{formatSize(part.bytes)}</span>}
      </div>
      <div className="min-w-0 border-l border-redlog-border-subtle pl-2">
        {'lines' in part ? <>
          <div className="font-mono">
            {part.lines.map((line, index) => <div key={index} title={line} className="overflow-hidden whitespace-pre text-ellipsis">{line || '\u00a0'}</div>)}
          </div>
          {part.more && <p>{t('activity.preview.more')}</p>}
        </> : part.status === 'failed' ? <div role="alert" className="flex items-center gap-2">
          {t('content.status.failed')}
          <Button type="button" level="quiet" size="compact" onClick={retry}>{t('common.retry')}</Button>
        </div> : <p>{t(part.status === 'binary' || part.status === 'empty' || part.status === 'partial'
          ? `content.${part.status}` : `content.status.${part.status}`)}</p>}
      </div>
    </div>)}
  </div>
}
