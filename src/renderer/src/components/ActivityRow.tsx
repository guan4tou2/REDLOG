import { ChatText, DotOutline, Globe, PushPin, Terminal, Wrench, type Icon } from '@phosphor-icons/react'
import { DeliveryExcludedIcon } from './DeliveryExcludedIcon'
import type { ActivityKind, ActivitySummary } from '../../../core/activity-contract'
import { useI18n } from '../i18n'
import { eventTitle, type Translate } from '../lib/eventTitle'
import { titleWithoutExit } from '../lib/timelineCard'
import { listRow } from '../lib/listRow'
import { agentTypeLabel } from '../lib/timelineDomain'
import { agentSourceName } from '../lib/agentSourceName'
import { formatTime } from '../lib/time'
import { activityResultLabel } from '../lib/commandStatus'

/** time | kind | content | target | result | source (01-activity prototype).
 *  The list is the container; narrow, the target column goes first.
 *  The source column is 96px so the longest built-in name ("Claude Code", about
 *  72–76px at 12px) is not cut. A plugin's longer name still truncates and keeps its title. */
// Below 480px of list (800 x 500 at 200%) the result and source columns
// narrow, so the message keeps room to be read (#398 review).
export const ROW_GRID = 'grid-cols-[72px_16px_minmax(0,1fr)_56px_64px] @min-[480px]:grid-cols-[72px_16px_minmax(0,1fr)_104px_96px] @min-[720px]:grid-cols-[72px_16px_minmax(0,1fr)_132px_104px_96px]'
/** The kind of activity as one leading mark. Chosen by the projection's kind,
 *  not by event type: an HTTP exchange and an AI tool call are kinds already.
 *  Phosphor icons, the repo's one icon set, in place of the Unicode marks
 *  ($ → ◇ ·) the row used to draw (UI v2 design bans). */
const KIND_ICON: Record<ActivityKind, Icon> = { command: Terminal, http: Globe, tool: Wrench, message: ChatText, event: DotOutline }
/** One kind's icon, at the 16px kind column's size. Module scope: the list,
 *  the Reader and the folded system run draw it. */
export function KindIcon({ kind }: { kind: ActivityKind }): JSX.Element {
  const Icon = KIND_ICON[kind] ?? DotOutline
  return <Icon size={14} aria-hidden data-kind-icon={kind in KIND_ICON ? kind : 'event'} />
}
/** What `eventTitle` leads a title with to say its kind. The glyph column says
 *  it on this row, so the content does not begin with it again. */
const KIND_LEAD: Partial<Record<ActivityKind, string>> = { command: '$ ', http: '[req] ' }
/** The row's content: the anchor's title, less what another column of the same
 *  row states — the kind (the glyph) and the exit code, when the result column
 *  shows that code. A result with no code leaves the title as it is. */
function rowTitle(item: ActivitySummary, t: Translate): string {
  const title = eventTitle(item.anchor, t)
  const lead = KIND_LEAD[item.kind]
  const body = lead && title.startsWith(lead) ? title.slice(lead.length) : title
  return titleWithoutExit(body, item.result?.exitCode)
}

/** What an operator calls the source of an operation: a named provider, else the
 *  event type as the filter's own source list names it. */
function sourceName(item: ActivitySummary, t: Translate): string {
  return item.provider ? agentSourceName(item.provider) : agentTypeLabel(item.anchor.agentType, t)
}

/** Where a row is drawn decides which test ids its cells carry: the list's own,
 *  the Reader's copy of the open row, or a faint neighbour that is only picture. */
export type RowPlace = 'list' | 'reader' | 'behind'
const IDS: Record<RowPlace, { kind?: string; content?: string; target?: string; result?: string; source?: string }> = {
  list: { kind: 'activity-kind', content: 'activity-content', target: 'activity-target', result: 'activity-result', source: 'activity-row-source' },
  reader: { kind: 'reader-kind', content: 'reader-headline', target: 'reader-target', result: 'reader-result', source: 'reader-badge' },
  behind: {}
}

/** The six cells of one activity row, for the grid that holds them. Module
 *  scope on purpose: the list row and the Reader draw the same cells, and a
 *  component declared inside another would remount on every render. */
export function ActivityRowCells({ item, filtering, place, excluded, cleanupTodo, pinned }: { item: ActivitySummary; filtering: boolean; place: RowPlace; excluded?: boolean; cleanupTodo?: boolean; pinned?: boolean }): JSX.Element {
  const { t } = useI18n()
  const ids = IDS[place]
  const r = activityResultLabel(item, t)
  const source = sourceName(item, t)
  const kind = `${source}, ${t(item.kind === 'tool' ? `activity.tool.${item.toolAction}` : `activity.kind.${item.kind}`)}`
  const target = item.anchor.targetId
  const title = rowTitle(item, t)
  return <>
    <time className="font-mono tabular-nums text-redlog-text-dim">{formatTime(item.firstAt, { seconds: true })}</time>
    <span data-testid={ids.kind} role="img" aria-label={kind} title={kind} className="flex items-center justify-center text-redlog-text-faint"><KindIcon kind={item.kind} /></span>
    <span data-testid={ids.content} className={listRow.content}>
      {excluded && <DeliveryExcludedIcon testId="activity-delivery-excluded" />}
      {cleanupTodo && <span data-testid="cleanup-todo-label" className="shrink-0 text-redlog-text-dim">{t('marker.cleanupTag')}</span>}
      {/* UI v2 §13.1: in the evidence basket. Quiet, like the cleanup word. */}
      {pinned && <span role="img" aria-label={t('pins.pinned')} title={t('pins.pinned')} data-testid="activity-pinned" className="shrink-0 text-redlog-text-dim"><PushPin size={13} aria-hidden /></span>}
      <span className={listRow.primary} title={title}>{title}</span>
      {filtering && <span className="shrink-0 text-redlog-text-dim">{t('activity.sources', { matches: item.matchedCount, context: item.contextCount })}</span>}
    </span>
    <span data-testid={ids.target} title={target ?? undefined} className={listRow.target}>{target ?? ''}</span>
    {/* A failure carries a word as well as its colour; success is the
        code alone; a state not known shows nothing (lib/commandStatus). */}
    <span data-testid={ids.result} title={r?.title} className={`overflow-hidden text-ellipsis whitespace-nowrap text-right font-mono tabular-nums ${r?.tone === 'fail' ? 'font-medium text-redlog-warn' : r?.tone === 'neutral' ? 'text-redlog-warn' : 'text-redlog-text-dim'}`}>
      {r && r.title && r.title !== r.text ? <><span aria-hidden="true">{r.text}</span><span className="sr-only">{r.title}</span></> : r?.text ?? ''}
    </span>
    <span data-testid={ids.source} title={source} className="min-w-0 truncate text-right text-redlog-text-faint">{source}</span>
  </>
}

/** A row drawn once more, not clickable: the open row at the head of the Reader,
 *  and the faint neighbours under it. Its own `@container`, so the target column
 *  answers to this row's width and not to the list's. */
export function ActivityRowStatic({ item, filtering, place }: { item: ActivitySummary; filtering: boolean; place: RowPlace }): JSX.Element {
  return <div className="@container min-w-0">
    <div className={listRow.rule}>
      <div className={`${ROW_GRID} ${listRow.box} ${listRow.meta}`}>
        <ActivityRowCells item={item} filtering={filtering} place={place} />
      </div>
    </div>
  </div>
}
