import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { ProjectionStatus, QueryLane, ReadFailure, ReadRequest, ReadResult } from '../../core/read-contract'
import { QUERY_LANE, type QueryOpen, type QueryCommand, type QueryKind, type QueryReply, type QueryResult, type QueryValues } from './query-protocol'

type Pending = { request: ReadRequest; resolve: (result: QueryResult) => void }
type Lane = {
  worker: Worker | null
  queue: Pending[]
  active: Pending | null
  ready: boolean
  retry: ReturnType<typeof setTimeout> | null
  failures: number[]
}

type Open = {
  context: QueryOpen
  signal: AbortSignal
  lanes: Record<QueryLane, Lane>
  stopOnAbort: () => void
}

const queueLimit: Record<QueryLane, number> = { interactive: 64, heavy: 16 }

function newLane(): Lane {
  return { worker: null, queue: [], active: null, ready: false, retry: null, failures: [] }
}

function workerPath(): string {
  const adjacent = path.join(__dirname, 'query-worker.js')
  return fs.existsSync(adjacent) ? adjacent : path.resolve(__dirname, '../../../out/main/query-worker.js')
}

function settleLane(lane: Lane, error: ReadFailure): void {
  lane.active?.resolve({ ok: false, error })
  lane.active = null
  for (const pending of lane.queue.splice(0)) pending.resolve({ ok: false, error })
}

function pump(lane: Lane): void {
  if (!lane.worker || !lane.ready || lane.active || lane.queue.length === 0) return
  const next = lane.queue.shift()!
  lane.active = next
  lane.worker.postMessage({ t: 'req', request: next.request } satisfies QueryCommand)
}

/** Each open has two read-only workers. Replies belong to the worker instance
 * and generation that accepted the request, even when a project reopens. */
export class ProjectQueryService {
  private open: Open | null = null
  private nextId = 0
  private closing: Promise<void> = Promise.resolve()

  start(context: QueryOpen, signal: AbortSignal): void {
    void this.stop()
    if (signal.aborted) return
    const stopOnAbort = () => { void this.stop() }
    const open: Open = { context, signal, lanes: { interactive: newLane(), heavy: newLane() }, stopOnAbort }
    this.open = open
    signal.addEventListener('abort', stopOnAbort, { once: true })
    this.spawn(open, 'interactive')
    this.spawn(open, 'heavy')
  }

  stop(): Promise<void> {
    const open = this.open
    if (!open) return this.closing
    this.open = null
    open.signal.removeEventListener('abort', open.stopOnAbort)
    const closing: Promise<unknown>[] = [this.closing]
    for (const lane of Object.values(open.lanes)) {
      if (lane.retry) clearTimeout(lane.retry)
      const worker = lane.worker
      const closeTimeout = lane.ready ? 1000 : 5000
      lane.worker = null
      settleLane(lane, 'project-changed')
      if (!worker) continue
      // Invalidate the generation immediately, then let in-flight native work
      // finish before closing. In particular, give SQLite's addon time to
      // finish loading in Electron before falling back to termination.
      closing.push(new Promise<void>(resolve => {
        const timeout = setTimeout(() => { void worker.terminate() }, closeTimeout)
        worker.once('exit', () => { clearTimeout(timeout); resolve() })
        worker.postMessage({ t: 'close' } satisfies QueryCommand)
      }))
    }
    this.closing = Promise.allSettled(closing).then(() => undefined)
    return this.closing
  }

  query<K extends QueryKind>(input: Omit<ReadRequest, 'id' | 'kind'> & { kind: K }): Promise<ReadResult<QueryValues[K]>> {
    return this.dispatch(input) as Promise<ReadResult<QueryValues[K]>>
  }

  private dispatch(input: Omit<ReadRequest, 'id'>): Promise<QueryResult> {
    const open = this.open
    if (!open || open.signal.aborted || input.generation !== open.context.generation) {
      return Promise.resolve({ ok: false, error: 'project-changed' })
    }
    if (!Object.hasOwn(QUERY_LANE, input.kind) || input.lane !== QUERY_LANE[input.kind as QueryKind] ||
      input.params !== null || input.minSeq !== 0) {
      return Promise.resolve({ ok: false, error: 'bad-request' })
    }
    const lane = open.lanes[input.lane]
    if (lane.retry) return Promise.resolve({ ok: false, error: 'service-restarting' })
    if (!lane.worker) return Promise.resolve({ ok: false, error: 'service-unavailable' })
    const replace = input.supersedes === undefined ? -1
      : lane.queue.findIndex(({ request }) => request.supersedes === input.supersedes)
    if (replace >= 0) lane.queue.splice(replace, 1)[0].resolve({ ok: false, error: 'superseded' })
    if (lane.queue.length >= queueLimit[input.lane]) return Promise.resolve({ ok: false, error: 'busy' })
    return new Promise(resolve => {
      lane.queue.push({ request: { ...input, id: ++this.nextId }, resolve })
      pump(lane)
    })
  }

  health() {
    const lanes = this.open?.lanes
    const status = !lanes ? 'unavailable'
      : Object.values(lanes).some(lane => !lane.worker && !lane.retry) ? 'unavailable'
      : Object.values(lanes).some(lane => lane.retry) ? 'restarting'
      : Object.values(lanes).every(lane => lane.ready) ? 'ready' : 'starting'
    return {
      status,
      queues: { interactive: lanes?.interactive.queue.length ?? 0, heavy: lanes?.heavy.queue.length ?? 0 },
      projections: [] as ProjectionStatus[]
    }
  }

  private spawn(open: Open, name: QueryLane): void {
    const lane = open.lanes[name]
    let worker: Worker
    try {
      worker = new Worker(workerPath())
    } catch {
      this.restart(open, name)
      return
    }
    lane.worker = worker
    const fail = () => {
      if (this.open !== open || lane.worker !== worker) return
      lane.worker = null
      lane.ready = false
      void worker.terminate()
      this.restart(open, name)
    }
    worker.once('error', fail)
    worker.once('exit', fail)
    worker.on('message', (message: QueryReply) => {
      if (this.open !== open || lane.worker !== worker || open.signal.aborted ||
        message.generation !== open.context.generation) return
      if (message.t === 'ready') {
        lane.ready = true
      } else {
        if (lane.active?.request.id !== message.id) return
        lane.active.resolve(message.result)
        lane.active = null
      }
      pump(lane)
    })
    worker.postMessage({ t: 'open', context: open.context, lane: name } satisfies QueryCommand)
  }

  private restart(open: Open, name: QueryLane): void {
    const lane = open.lanes[name]
    const now = Date.now()
    lane.failures = lane.failures.filter(at => now - at < 300_000)
    lane.failures.push(now)
    if (lane.failures.length >= 5) {
      settleLane(lane, 'service-unavailable')
      return
    }
    settleLane(lane, 'service-restarting')
    lane.retry = setTimeout(() => {
      lane.retry = null
      if (this.open === open) this.spawn(open, name)
    }, 1000 * 2 ** (lane.failures.length - 1))
  }
}
