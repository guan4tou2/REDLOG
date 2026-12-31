import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { ProjectionStatus, QueryLane, ReadFailure, ReadRequest, ReadResult } from '../../core/read-contract'
import type { DerivedOp } from '../../core/derived-ops'
import { point } from '../../core/perf-marks'
import { wellFormed, type QueryOpen, type QueryCommand, type QueryKind, type QueryParams, type QueryReply, type QueryResult, type QueryValues } from './query-protocol'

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
  /** Derived ops the heavy worker has not acknowledged, in the order sent. */
  ops: Array<{ seq: number; op: DerivedOp }>
}

/** Links held unacknowledged. Past this, new ones are dropped: a dropped link
 *  is a row above the watermark, which catch-up reaches and every reader reads
 *  from its source meanwhile. A prune is never dropped here: it is small, and
 *  one loop over many files sends more than this before the worker can answer.
 *  A prune lost with its session (the project closed, the lane gave up) is
 *  made up by the recheck of the next open's catch-up. */
const OPS_HELD = 10_000

export interface QueryServiceOptions {
  /** The heavy worker could not write the body index. */
  onDerivedError?: (error: Error) => void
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
  private nextOp = 0
  private closing: Promise<void> = Promise.resolve()

  constructor(private readonly options: QueryServiceOptions = {}) {}

  start(context: QueryOpen, signal: AbortSignal): void {
    void this.stop()
    if (signal.aborted) return
    const stopOnAbort = () => { void this.stop() }
    const open: Open = { context, signal, lanes: { interactive: newLane(), heavy: newLane() }, stopOnAbort, ops: [] }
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

  query<K extends QueryKind>(input: Omit<ReadRequest, 'id' | 'kind' | 'params'> & { kind: K; params: QueryParams[K] }): Promise<ReadResult<QueryValues[K]>> {
    return this.dispatch(input as Omit<ReadRequest, 'id'>) as Promise<ReadResult<QueryValues[K]>>
  }

  private dispatch(input: Omit<ReadRequest, 'id'>): Promise<QueryResult> {
    const open = this.open
    if (!open || open.signal.aborted || input.generation !== open.context.generation) {
      return Promise.resolve({ ok: false, error: 'project-changed' })
    }
    if (!wellFormed(input)) return Promise.resolve({ ok: false, error: 'bad-request' })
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

  /** Hand a derived op to the heavy worker, the body index's one writer
   *  (Spec 074 FR-040, T045). It goes past the request queue: it is never
   *  `busy`, never superseded, and never waits behind a queued read, only
   *  behind the read the worker is running. An op for another project than
   *  the open one is dropped; nothing of that project is open to write. */
  derivedOp(op: DerivedOp): void {
    const open = this.open
    if (!open || open.signal.aborted || op.projectDir !== open.context.projectDir) return
    // An archived project's heavy worker writes nothing, so it would never acknowledge one.
    if (open.context.archived) return
    const lane = open.lanes.heavy
    if (!lane.worker && !lane.retry) return // Given up: nobody will take it this session.
    // Every op is followed by a slice, so one still held wakes the worker too.
    if (op.op === 'wake' && open.ops.length) return
    if (op.op === 'link-body' && open.ops.length >= OPS_HELD) return
    const entry = { seq: ++this.nextOp, op }
    open.ops.push(entry)
    if (lane.worker) lane.worker.postMessage({ t: 'derived-op', generation: open.context.generation, seq: entry.seq, op } satisfies QueryCommand)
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
      // Arrived, and cloned: a long delay ending here is the clone.
      if (message.t === 'res') point(`query reply ${lane.active?.request.kind ?? '?'}`)
      if (this.open !== open || lane.worker !== worker || open.signal.aborted ||
        message.generation !== open.context.generation) return
      if (message.t === 'ready') {
        lane.ready = true
      } else if (message.t === 'derived-done') {
        const at = open.ops.findIndex(entry => entry.seq === message.seq)
        if (at >= 0) open.ops.splice(0, at + 1)
        return
      } else if (message.t === 'derived-error') {
        try { this.options.onDerivedError?.(new Error(message.message)) } catch { /* A reporter cannot stop the service. */ }
        return
      } else {
        if (lane.active?.request.id !== message.id) return
        lane.active.resolve(message.result)
        lane.active = null
      }
      pump(lane)
    })
    worker.postMessage({ t: 'open', context: open.context, lane: name } satisfies QueryCommand)
    // A restarted heavy worker gets every op its predecessor did not
    // acknowledge, in order, before any read: the worker takes messages in
    // the order they were posted.
    if (name === 'heavy') for (const { seq, op } of open.ops)
      worker.postMessage({ t: 'derived-op', generation: open.context.generation, seq, op } satisfies QueryCommand)
  }

  private restart(open: Open, name: QueryLane): void {
    const lane = open.lanes[name]
    const now = Date.now()
    lane.failures = lane.failures.filter(at => now - at < 300_000)
    lane.failures.push(now)
    if (lane.failures.length >= 5) {
      settleLane(lane, 'service-unavailable')
      if (name === 'heavy') open.ops.length = 0
      return
    }
    settleLane(lane, 'service-restarting')
    lane.retry = setTimeout(() => {
      lane.retry = null
      if (this.open === open) this.spawn(open, name)
    }, 1000 * 2 ** (lane.failures.length - 1))
  }
}
