// First: SQLite reads URI filenames only if this ran before better-sqlite3 loaded.
import '../../core/db/sqlite-uri-env'
import { parentPort } from 'node:worker_threads'
import { closeDB, getReadonlyDB, openReadonlyProjectDB } from '../../core/db/index'
import { ViewFiles } from '../../core/bundle-import/resolver'
import { aggregateTargets } from '../../core/db/event-aggregates'
import { browserOwnHostCandidates } from '../../core/http-browser-own'
import { queryActivityMatchingIds, queryActivityMembers, queryActivityPage } from '../../core/db/activity-queries'
import { executeEventQuery } from '../../core/db/event-queries'
import { querySourceSessions } from '../../core/source-sessions'
import type { ReadRequest } from '../../core/read-contract'
import { readFailure, wellFormed, type QueryCommand, type QueryKind, type QueryParams, type QueryReply, type QueryResult, type QueryValues } from './query-protocol'

function start(port: NonNullable<typeof parentPort>): void {
  let open: Extract<QueryCommand, { t: 'open' }> | null = null
  const reply = (message: QueryReply) => port.postMessage(message)
  const read: { [K in QueryKind]: (params: QueryParams[K]) => QueryValues[K] } = {
    aggregateTargets: () => aggregateTargets(),
    browserOwnHosts: () => browserOwnHostCandidates(),
    activityPage: queryActivityPage,
    activityMembers: queryActivityMembers,
    activityMatchingIds: ({ request, matchKey }) => queryActivityMatchingIds(request, matchKey),
    eventQuery: executeEventQuery,
    sourceSessions: querySourceSessions
  }
  const query = (request: ReadRequest): QueryResult => {
    if (request.generation !== open?.context.generation) return { ok: false, error: 'project-changed' }
    if (!wellFormed(request) || request.lane !== open.lane) return { ok: false, error: 'bad-request' }
    const run = read[request.kind] as (params: unknown) => QueryValues[QueryKind]
    const db = getReadonlyDB()
    return db.transaction(() => {
      const marks = db.prepare(`
        SELECT COALESCE((SELECT MAX(rowid) FROM events), 0) AS chainedMaxRowId,
               COALESCE((SELECT MAX(rowid) FROM events_logged), 0) AS loggedMaxRowId
      `).get() as { chainedMaxRowId: number; loggedMaxRowId: number }
      return { ok: true, value: run(request.params), asOf: { seq: 0, ...marks }, completeness: { kind: 'complete' } } as const
    })()
  }

  port.on('message', (command: QueryCommand) => {
    switch (command.t) {
      case 'open':
        openReadonlyProjectDB(command.context.projectDir, command.context.engagementId, {
          archived: command.context.archived,
          ...(command.context.viewDir ? { viewFiles: ViewFiles.open(command.context.viewDir) ?? undefined, view: true } : {}),
        })
        open = command
        reply({ t: 'ready', generation: open.context.generation })
        break
      case 'req': {
        const { request } = command
        let result: QueryResult
        try { result = query(request) } catch (error) { result = readFailure(error) }
        reply({ t: 'res', id: request.id, generation: request.generation, result })
        break
      }
      case 'close':
        closeDB()
        port.close()
        break
    }
  })
}

if (parentPort) start(parentPort)
