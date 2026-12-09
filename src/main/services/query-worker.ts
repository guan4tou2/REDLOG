import { parentPort } from 'node:worker_threads'
import { closeDB, getReadonlyDB, openReadonlyProjectDB } from '../../core/db/index'
import { aggregateTargets, type TargetAggregate } from '../../core/db/event-aggregates'
import type { ReadRequest, ReadResult } from '../../core/read-contract'
import { AGGREGATE_TARGETS, type QueryCommand, type QueryReply } from './query-protocol'

function start(port: NonNullable<typeof parentPort>): void {
  let open: Extract<QueryCommand, { t: 'open' }> | null = null
  const reply = (message: QueryReply) => port.postMessage(message)
  const query = (request: ReadRequest): ReadResult<TargetAggregate[]> => {
    if (request.generation !== open?.context.generation) return { ok: false, error: 'project-changed' }
    if (request.kind !== AGGREGATE_TARGETS.kind || request.lane !== open.lane ||
      request.lane !== AGGREGATE_TARGETS.lane || request.params !== null || request.minSeq !== 0) {
      return { ok: false, error: 'bad-request' }
    }
    const db = getReadonlyDB()
    return db.transaction(() => {
      const marks = db.prepare(`
        SELECT COALESCE((SELECT MAX(rowid) FROM events), 0) AS chainedMaxRowId,
               COALESCE((SELECT MAX(rowid) FROM events_logged), 0) AS loggedMaxRowId
      `).get() as { chainedMaxRowId: number; loggedMaxRowId: number }
      return { ok: true, value: aggregateTargets(), asOf: { seq: 0, ...marks }, completeness: { kind: 'complete' } } as const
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
        let result: ReadResult<TargetAggregate[]>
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
