import { parentPort } from 'node:worker_threads'
import { closeDB, getReadonlyDB, openReadonlyProjectDB } from '../../core/db/index'
import { aggregateTargets } from '../../core/db/event-aggregates'
import { browserOwnHostCandidates } from '../../core/http-browser-own'
import type { ReadRequest } from '../../core/read-contract'
import { QUERY_LANE, type QueryCommand, type QueryKind, type QueryReply, type QueryResult, type QueryValues } from './query-protocol'

function start(port: NonNullable<typeof parentPort>): void {
  let open: Extract<QueryCommand, { t: 'open' }> | null = null
  const reply = (message: QueryReply) => port.postMessage(message)
  const read: { [K in QueryKind]: () => QueryValues[K] } = {
    aggregateTargets,
    browserOwnHosts: browserOwnHostCandidates
  }
  const query = (request: ReadRequest): QueryResult => {
    if (request.generation !== open?.context.generation) return { ok: false, error: 'project-changed' }
    if (!Object.hasOwn(QUERY_LANE, request.kind) || request.lane !== open.lane ||
      request.lane !== QUERY_LANE[request.kind as QueryKind] || request.params !== null || request.minSeq !== 0) {
      return { ok: false, error: 'bad-request' }
    }
    const db = getReadonlyDB()
    return db.transaction(() => {
      const marks = db.prepare(`
        SELECT COALESCE((SELECT MAX(rowid) FROM events), 0) AS chainedMaxRowId,
               COALESCE((SELECT MAX(rowid) FROM events_logged), 0) AS loggedMaxRowId
      `).get() as { chainedMaxRowId: number; loggedMaxRowId: number }
      return { ok: true, value: read[request.kind as QueryKind](), asOf: { seq: 0, ...marks }, completeness: { kind: 'complete' } } as const
    })()
  }

  port.on('message', (command: QueryCommand) => {
    switch (command.t) {
      case 'open':
        openReadonlyProjectDB(command.context.projectDir, command.context.engagementId)
        open = command
        reply({ t: 'ready', generation: open.context.generation })
        break
      case 'req': {
        const { request } = command
        let result: QueryResult
        try { result = query(request) } catch { result = { ok: false, error: 'failed' } }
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
