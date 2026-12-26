// What the Feed row's context menu copies (UI v2 spec §3, "右鍵選單"): the
// row as Markdown, the command as typed, and for an HTTP exchange its request
// as raw HTTP or as curl. Each is the copy the record's own view already
// offers (the Timeline inspector's snippet, HttpDetail's two request copies),
// read the same way, so a row copied from the Feed says what it says there.

import type { ActivitySummary } from '../../../core/activity-contract'
import type { RedLogEvent } from '../../../core/db/events'
import { eventTitle } from './eventTitle'
import { evidenceToMarkdown, httpSnippet, timelineSnippet } from './evidenceSnippet'
import { recordedRawRequest, recordedRequestCurl, type RecordedRequestError } from './recordedRequestCurl'
import { LANE_LABEL_KEYS, toLane } from './timelineDomain'
import { kindTagOf } from '../../../core/kinds/tag'

type Translate = (key: string, vars?: Record<string, string | number>) => string
type Anchor = ActivitySummary['anchor']

// Kinds are asked of the registry's tag, not compared field by field (Spec 072).
const tagOf = (row: Pick<Anchor, 'agentType' | 'data'>): string => kindTagOf(row.agentType, row.data ?? {})
const isRequest = (row: Pick<Anchor, 'agentType' | 'data'>): boolean => tagOf(row) === 'scanner:http_request_start'

const flowId = (anchor: Anchor): string => typeof anchor.data?.flow_id === 'string' ? anchor.data.flow_id : ''

/** The rows of the anchor's HTTP flow, or the anchor alone without a flow. */
async function flowRows(anchor: Anchor): Promise<RedLogEvent[]> {
  const id = flowId(anchor)
  return id ? await window.redlog.events.queryByFlowId(id) : await window.redlog.events.getById([anchor.id])
}

/** The command as typed, for a command row; null for anything else. */
export function activityCommand(item: ActivitySummary): string | null {
  const command = item.anchor.data?.command
  return item.kind === 'command' && tagOf(item.anchor).startsWith('shell:') && typeof command === 'string' && command ? command : null
}

/** The row as a Markdown snippet. An HTTP row is its exchange (request line
 *  and status line), read from its flow so it has whichever half is not the
 *  anchor; anything else is the Timeline's snippet for the anchor. Null when
 *  the exchange could not be read. */
export async function activityMarkdown(item: ActivitySummary, t: Translate): Promise<string | null> {
  if (item.kind === 'http') {
    const snippet = await flowRows(item.anchor).then(httpSnippet).catch(() => null)
    return snippet ? evidenceToMarkdown(snippet, t) : null
  }
  const anchor = item.anchor
  const kind = t(LANE_LABEL_KEYS[toLane(anchor.agentType, anchor.data?.subtype as string | undefined)])
  return evidenceToMarkdown(timelineSnippet(anchor, kind, eventTitle(anchor, t)), t)
}

/** The request row of an HTTP exchange: the anchor when it is the request,
 *  else the request row of its flow. */
async function requestRow(anchor: Anchor): Promise<Anchor | null> {
  if (isRequest(anchor)) return anchor
  const rows = await flowRows(anchor).catch(() => [])
  return rows.find(isRequest) ?? null
}

/** The exchange's request as raw HTTP (`.req`) or as a curl command. It
 *  refuses for the reasons HttpDetail's copies refuse, in the same words. */
export async function activityRequestCopy(item: ActivitySummary, projectId: string, as: 'raw' | 'curl'): Promise<{ text: string } | { error: RecordedRequestError }> {
  const request = await requestRow(item.anchor)
  if (!request) return { error: 'readFailed' }
  if (as === 'curl') {
    const result = await recordedRequestCurl(request.data ?? {}, projectId, request.id)
    return 'command' in result ? { text: result.command } : result
  }
  return await recordedRawRequest(request.data ?? {}, projectId, request.id)
}
