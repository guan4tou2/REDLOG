import type { SourceSessionRequest } from '../../core/source-sessions'
import { prepareEventContent, describeEventContent, readEventContent, findEventContent, createContentAnchor, resolveContentAnchor, readContentForClipboard, previewSavedScan } from '../../core/evidence-content'
import { commandsNamingArtifact } from '../../core/scan-output-flags'
import type { ScanArtifactPreview } from '../../core/scan-preview'
import { saveEventContent } from '../../core/saved-content-delivery'
import { streamCompletion } from '../../core/stream-completion'
import { clipboard, dialog } from 'electron'
import type { ContentReadRequest, ContentFindRequest } from '../../core/content-contract'
import type { ActivityRequest, ActivityMembersRequest } from '../../core/activity-contract'
import { writeAnswerMarks } from '../../core/delivery/marks'
import type { WorkerReadKind, IpcContext } from './types'
import { handle, projectGate, type ProjectCall } from './handle'
import { PROJECT_CHANGED, isProjectChanged } from '../../core/ipc-outcome'
import type { QueryParams } from '../services/query-protocol'
import {
  queryEvents, queryEventsPage, queryHttpFlowPage, queryEventById, cleanupTodoIds, queryEventCausalChain, queryByFlowId, queryStreamSegments, queryCommandOutput, queryCommandEnds, commandEvidence,
  fetchToolCounterparts, fetchToolCauseEvidence, fetchToolTargets, type EventQueryRequest, type ToolPairKey, type ToolCauseKey,
  countEvents, spanEvents, matchEventIds, type EventCountRequest, type EventMatchRequest,
  getEventCount, getLootCount, lootCountIsPartial, distinctAgentTypes,
  queryScreenshotPage,
  distinctHosts,
  type RedLogEvent, type EventTierFilter, type EventFilter, type EventQueryOptions
} from '../../core/db/events'
import { loadConfig, personalDomainsForScope, snapshotScope } from '../../core/config'
import { classifyScope, isPersonalDomain } from '../../core/scope-evaluator'
import { getProjectDir as getProjectPath } from '../../core/project-manager'
import { setEventNote, getEventNote, getAnnotatedIds } from '../../core/db/event-notes'
import { getPinnedIds, setPinned } from '../../core/db/event-pins'
import { dbReadOnly, getProjectDir, viewFiles } from '../../core/db/index'
import { attributionStats } from '../../core/socket-attribution'
import { readBody as readHttpBody, readViewBody, type BodyRef } from '../../core/http-body-store'
import { httpBodyIndexProgress } from '../../core/http-body-index'
import { sendDerivedOp } from '../../core/derived-ops'
import type { GatedIpc } from './gate'

export function registerEventsIpc(ipc: GatedIpc, ctx: IpcContext): void {
  ipc.handle('events:commandEvidence', () =>
    ctx.getActiveProject() ? commandEvidence() : { builtin: false, external: false })
  // The one read of the open project's scope for every handler below.
  const activeScope = (): ReturnType<typeof snapshotScope> | null => {
    const project = ctx.getActiveProject()
    return project ? snapshotScope(loadConfig(getProjectPath(project))) : null
  }
  const withActiveScope = <T extends Pick<EventFilter, 'inScopeOnly' | 'hidePersonal'>>(opts: T): T => {
    if (!opts.inScopeOnly && !opts.hidePersonal) return opts
    const scope = activeScope()
    if (!scope) return opts
    return {
      ...opts,
      scope: { targets: scope.targets, excludeTargets: scope.excludeTargets },
      ...(opts.hidePersonal ? { personalDomains: personalDomainsForScope(scope) } : {})
    }
  }

  // The sidebar reports the default Loot view's population. Sidebars do not
  // inherit the operator's temporary view filters.
  ipc.handle('loot:getCount', () =>
    ctx.getActiveProject() ? getLootCount(withActiveScope({ hidePersonal: true })) : 0)
  ipc.handle('loot:countIsPartial', () =>
    ctx.getActiveProject() ? lootCountIsPartial(withActiveScope({ hidePersonal: true })) : false)

  ipc.handle('events:query', (_e, opts: EventQueryOptions) =>
    ctx.getActiveProject() ? queryEvents(withActiveScope(opts ?? {})) : [])

  ipc.handle('events:queryPage', (_e, opts: import('../../core/db/events').HttpFlowQueryOptions) =>
    ctx.getActiveProject()
      ? queryEventsPage(withActiveScope(opts ?? {}))
      : { items: [], hasMore: false, nextCursor: null })

  ipc.handle('events:queryHttpFlowPage', (_e, opts: import('../../core/db/events').HttpFlowQueryOptions) =>
    ctx.getActiveProject()
      ? queryHttpFlowPage(withActiveScope(opts ?? {}))
      : { items: [], flowCount: 0, hasMore: false, nextCursor: null })

  ipc.handle('events:getCount', (_e, tier: EventTierFilter) =>
    ctx.getActiveProject() ? getEventCount({ tier }) : 0)

  // Spec 017. The renderer parses and sends the result, so it can show how the
  // query was read without a round trip and a parse failure never becomes a
  // query. Scope is still attached here: a renderer-supplied predicate narrows,
  // it never widens past the active project's scope snapshot.
  // A read in the query worker that fails because its project closed or
  // was switched meanwhile answers PROJECT_CHANGED; any other failure rejects
  // with the worker's message, so it is never an empty answer.
  const workerRead = <K extends WorkerReadKind>(call: Pick<ProjectCall, 'isCurrent'>, kind: K, params: QueryParams[K]) =>
    ctx.readQuery(kind, params).catch((error: unknown) => {
      if (!call.isCurrent() || (error instanceof Error && error.message === 'project-changed')) return PROJECT_CHANGED
      throw error
    })
  // The search runs in the query worker (#19): the first text search held
  // the main thread for 452 ms at 200k rows. A failed read rejects with the
  // worker's message; one whose project closed or was switched meanwhile
  // answers PROJECT_CHANGED.
  ipc.handle('events:runQuery', async (_e, req: EventQueryRequest) => {
    const project=ctx.getActiveProject()
    if(!project)return {items:[],hasMore:false,nextCursor:null}
    const projectId=ctx.getCurrentEngagementId()
    const result=await workerRead({isCurrent:()=>ctx.getActiveProject()?.id===project.id},'eventQuery',{...req,filter:withActiveScope(req.filter??{})})
    if(isProjectChanged(result))return result
    if(result.bodyCoverage)result.bodyCoverage.projectId=projectId
    return result
  })
  ipc.handle('events:bodyIndexStatus', () => {
    if (!ctx.getActiveProject()) return { rows: 0, total: 0 }
    const progress = httpBodyIndexProgress()
    // Rows wait above the writer's watermark: the Search footer asks until
    // they are gone, so make sure the heavy worker is catching up.
    if (progress.rows > 0) sendDerivedOp({ op: 'wake', projectDir: getProjectDir() })
    return progress
  })

  // A delayed renderer request must not run against a newly opened database:
  // each of these names its project, and `handle` answers PROJECT_CHANGED
  // when that is not the open one (#179).
  const gate = projectGate(ctx)
  const claimed = (args: unknown[]): unknown => (args[0] as { projectId?: unknown } | undefined)?.projectId
  const owned = { needsProject: true, gate, claimedProject: claimed } as const
  const activityRequest = <T extends ActivityRequest>(req: T): T => ({ ...req, filter: withActiveScope(req.filter ?? {}) })
  const contentAllowed = (projectId: unknown): boolean => Boolean(ctx.getActiveProject() && typeof projectId === 'string' && projectId === ctx.getCurrentEngagementId())
  // The Activity reads run in the query worker (Spec 074 T031): building and
  // catching up the projection took 13 s on the main thread at 200k rows. So
  // does the source Session catalogue (#19). A read that fails there rejects,
  // and the renderer shows a failed read; a project that changed meanwhile
  // answers PROJECT_CHANGED as before.
  handle(ipc, 'events:sourceSessions', owned, (call, req: SourceSessionRequest) => workerRead(call, 'sourceSessions', req))
  handle(ipc, 'events:activityPage', owned, (call, req: ActivityRequest) => workerRead(call, 'activityPage', activityRequest(req)))
  handle(ipc, 'events:activityMembers', owned, (call, req: ActivityMembersRequest) => workerRead(call, 'activityMembers', activityRequest(req)))

  handle(ipc, 'events:excludeActivityMatches', owned, async (call, req: ActivityRequest, matchKey: unknown) => {
    const operatorId = ctx.getCurrentOperatorId()
    if (!operatorId || typeof matchKey !== 'string') return false
    try {
      const ids = await ctx.readQuery('activityMatchingIds', { request: activityRequest(req), matchKey })
      // The ids are the project the read was asked about; one opened since
      // then gets no marks (`handle` answers PROJECT_CHANGED).
      if (!call.isCurrent()) return false
      return writeAnswerMarks(ids, 'withhold', { engagementId: call.projectId, operatorId }, 'operator-excluded') !== null
    } catch { return false }
  })

  /** The most of one body httpBody:read returns in a view. */
  const VIEW_BODY_MAX_BYTES = 64 * 1024 ** 2
  const deniedContent = () => ({ ok: false as const, status: 'denied' as const, message: 'Content project changed; reopen the source' })
  const prepared = async <T>(projectId: string, eventId: string, read: () => T) => {
    if (!contentAllowed(projectId)) return deniedContent()
    const ready = await prepareEventContent(projectId, eventId)
    if (!contentAllowed(projectId)) return deniedContent()
    return ready.ok ? read() : ready
  }
  ipc.handle('content:list', (_e, req: { projectId: string; eventId: string }) =>
    prepared(req?.projectId, req?.eventId, () => describeEventContent(req.projectId, req.eventId)))
  // #176: a fact preview of an attached Nmap, ffuf or nuclei file, read from
  // the verified copy; null when the file is none of those. Display only.
  ipc.handle('content:scanPreview', (_e, req: { projectId: string; eventId: string }) =>
    prepared(req?.projectId, req?.eventId, () => {
      const read = previewSavedScan(req.projectId, req.eventId)
      if (!read.ok || !read.value) return read as import('../../core/content-contract').ContentResult<ScanArtifactPreview | null>
      return { ok: true as const, value: { preview: read.value, namedBy: commandsNamingArtifact(req.eventId) } }
    }))
  ipc.handle('content:read', (_e, req: ContentReadRequest) =>
    prepared(req?.ref?.projectId, req?.ref?.eventId, () => readEventContent(req)))
  ipc.handle('content:find', (_e, req: ContentFindRequest) =>
    prepared(req?.ref?.projectId, req?.ref?.eventId, () => findEventContent(req)))
  ipc.handle('content:anchor', (_e, req: import('../../core/content-contract').ContentAnchorRequest) =>
    prepared(req?.ref?.projectId, req?.ref?.eventId, () => createContentAnchor(req)))
  ipc.handle('content:resolveAnchor', (_e, req: import('../../core/content-contract').ContentAnchor) =>
    prepared(req?.ref?.projectId, req?.ref?.eventId, () => resolveContentAnchor(req)))
  ipc.handle('content:copySaved', (_e, ref: import('../../core/content-contract').ContentRef) => prepared(ref?.projectId, ref?.eventId, () => {
    const result = readContentForClipboard(ref)
    if (!result.ok) return result
    try { clipboard.writeText(result.value.text); return { ok: true, value: { bytes: result.value.bytes } } }
    catch (error) { return { ok: false, status: 'failed', message: String(error) } }
  }))
  ipc.handle('content:save', async (_e, ref: import('../../core/content-contract').ContentRef) => {
    if(!contentAllowed(ref?.projectId))return deniedContent()
    const ready = await prepareEventContent(ref.projectId, ref.eventId)
    if (!contentAllowed(ref.projectId)) return deniedContent()
    if (!ready.ok) return ready
    const checked=readEventContent({ref,limit:4})
    if(!checked.ok)return checked
    const options={defaultPath:`${ref.eventId.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,80)}-${ref.field}.${checked.value.format==='binary'?'bin':'txt'}`}
    const win=ctx.getMainWindow()
    const chosen=win ? await dialog.showSaveDialog(win,options) : await dialog.showSaveDialog(options)
    if(chosen.canceled||!chosen.filePath)return {ok:true,value:null}
    return saveEventContent(ref,chosen.filePath,()=>contentAllowed(ref.projectId))
  })


  // Spec 038. The Timeline's total and "earlier matches", and the check of
  // rows it already holds, go through the same predicates as its pages. Scope
  // is attached here as for the pages, so the answers agree with them.
  ipc.handle('events:count', (_e, req: EventCountRequest) =>
    ctx.getActiveProject()
      ? countEvents({ ...req, filter: withActiveScope(req?.filter ?? {}) })
      : 0)

  // First and last row over the same predicates as `events:count`, for the
  // Timeline's whole-project span.
  ipc.handle('events:span', (_e, req: EventCountRequest) =>
    ctx.getActiveProject()
      ? spanEvents({ ...req, filter: withActiveScope(req?.filter ?? {}) })
      : null)

  ipc.handle('events:matchIds', (_e, req: EventMatchRequest) =>
    ctx.getActiveProject()
      ? matchEventIds({ ...req, ids: req?.ids ?? [], filter: withActiveScope(req?.filter ?? {}) })
      : [])

  ipc.handle('events:toolCounterparts', (_e, keys: ToolPairKey[]) =>
    ctx.getActiveProject() ? fetchToolCounterparts(keys ?? []) : [])

  // #15: the captured rows that name a tool call (the Transcript's provenance).
  ipc.handle('events:toolCauseEvidence', (_e, keys: ToolCauseKey[]) =>
    ctx.getActiveProject() ? fetchToolCauseEvidence(keys ?? []) : [])

  // #15: the host each AI tool call on the page aims at (the Transcript's target filter).
  ipc.handle('events:toolTargets', (_e, ids: string[]) =>
    ctx.getActiveProject() ? fetchToolTargets(ids ?? []) : [])

  ipc.handle('events:distinctAgentTypes', () =>
    ctx.getActiveProject() ? distinctAgentTypes() : [])

  ipc.handle('events:aggregateTargets', () =>
    ctx.getActiveProject() ? ctx.readTargetAggregates() : [])

  // Hosts that only the operator's browser asked for on its own, minus what the
  // active scope already settles. Never throws: the page shows nothing on `ok: false`.
  ipc.handle('http:backgroundHosts', async () => {
    const project = ctx.getActiveProject()
    if (!project) return { ok: false as const }
    try {
      const candidates = await ctx.readBrowserOwnHosts()
      const scope = ctx.getActiveProject() === project ? activeScope() : null
      if (!scope) return { ok: false as const }
      const policy = { targets: scope.targets, excludeTargets: scope.excludeTargets }
      const personal = { ...policy, personalDomains: personalDomainsForScope(scope) }
      const hosts = candidates.filter(({ host }) => {
        const status = classifyScope(host, policy).status
        return status !== 'in-scope' && status !== 'excluded' && !isPersonalDomain(host, personal)
      })
      return { ok: true as const, hosts, requests: hosts.reduce((sum, h) => sum + h.requests, 0) }
    } catch { return { ok: false as const } }
  })

  ipc.handle('events:queryScreenshotPage', (_e, opts: { limit?: number; cursor?: string | null; trigger?: string | null; targetId?: string | null }) =>
    ctx.getActiveProject()
      ? queryScreenshotPage(opts ?? {})
      : { items: [], hasMore: false, nextCursor: null })

  ipc.handle('events:distinctHosts', () =>
    ctx.getActiveProject() ? distinctHosts() : [])

  ipc.handle('events:queryByFlowId', (_e, flowId: string) =>
    ctx.getActiveProject() ? queryByFlowId(flowId) : [])

  ipc.handle('events:streamCompletion', (_e, flowId: string) =>
    ctx.getActiveProject() && typeof flowId === 'string' && flowId ? streamCompletion(queryStreamSegments(flowId)) : null)

  ipc.handle('events:commandOutput', (_e, commandId: string) => {
    const rows = ctx.getActiveProject() && typeof commandId === 'string' && commandId ? queryCommandOutput(commandId, 2001) : []
    return { items: rows.slice(0, 2000), hasMore: rows.length > 2000 }
  })

  ipc.handle('events:commandEnds', (_e, commandIds: string[]) =>
    ctx.getActiveProject() && Array.isArray(commandIds) ? queryCommandEnds(commandIds.map(String)) : [])

  // UI v2 §13.7: the renderer names rows; the answer comes from the stored
  // rows (marker-category isCleanupTodo), never from the caller.
  ipc.handle('events:cleanupTodoIds', (_e, ids: unknown) =>
    ctx.getActiveProject() ? cleanupTodoIds(ids) : [])

  ipc.handle('events:getById', (_e, ids: string[]) =>
    ctx.getActiveProject() && Array.isArray(ids)
      ? ids.slice(0, 200).map((id) => queryEventById(String(id))).filter((e): e is RedLogEvent => e !== null)
      : [])

  ipc.handle('events:causalChain', (_e, anchorId: string, opts?: { maxDepth?: number; eventLimit?: number }) =>
    ctx.getActiveProject() && typeof anchorId === 'string'
      ? queryEventCausalChain(anchorId, opts ?? {})
      : { anchorId, anchorFound: false, events: [], edges: [], unavailableCauseIds: [], truncated: false })

  // An annotation, never a change to the event: the row is hashed and
  // immutable, and a note written an hour later must not touch it.
  ipc.handle('events:setNote', (_e, eventId: string, note: unknown) => {
    if (!ctx.getActiveProject() || typeof eventId !== 'string' || typeof note !== 'string') return null
    // Bounded so a paste of a whole stdout cannot become an unreadable note
    // the operator has no way to shorten from the UI.
    return setEventNote(eventId, note.slice(0, 4000))
  })

  // Which events carry a note, in one read. The Timeline needs it per row —
  // an annotated event never folds into a summary, because a row a person
  // reached out and wrote on is not noise to be collapsed.
  // Whether the command→traffic join has produced anything this session. The
  // Timeline needs it to tell "nothing was caused" apart from "this host
  // cannot answer who owns a socket" — the two look identical on screen.
  ipc.handle('events:attributionStats', () => attributionStats())

  ipc.handle('events:annotatedIds', () => {
    if (!ctx.getActiveProject()) return []
    return [...getAnnotatedIds()]
  })

  // The evidence basket (UI v2 spec section 13.1). Ids only: a pin is a local
  // pick, off the chain, and `readOnly` says the basket cannot change here.
  ipc.handle('events:pins', () => {
    if (!ctx.getActiveProject()) return { ok: false as const, error: 'no-project' as const }
    return { ok: true as const, ids: getPinnedIds(), readOnly: dbReadOnly() }
  })

  ipc.handle('events:setPinned', (_e, ids: unknown, pinned: unknown) => {
    if (!ctx.getActiveProject()) return { ok: false as const, error: 'no-project' as const }
    return setPinned(ids, pinned)
  })

  ipc.handle('events:getNote', (_e, eventId: string) => {
    if (!ctx.getActiveProject() || typeof eventId !== 'string') return null
    return getEventNote(eventId)
  })

  ipc.handle('httpBody:read', (_e, ref: BodyRef) => {
    if (!ctx.getActiveProject()) return null
    // In a bundle view: by the ref's SHA-256 among the verified manifest's files.
    const files = viewFiles()
    if (files) return readViewBody(files, ref, VIEW_BODY_MAX_BYTES)
    return readHttpBody(ref)
  })
}
