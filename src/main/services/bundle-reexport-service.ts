// C3.2(a) PR B2d-2: run one re-export at a time in its worker, and stop it.
//
// Cancel sets a flag the worker checks between lines; reexportView then
// removes what it made and the worker answers `cancelled`. A worker that has
// not answered within the grace period, or that dies, is terminated, and the
// folders it reported (`reserved`) are removed here. Quit terminates at once,
// waits a short while for the thread to stop, and then removes them.

import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { REEXPORT_REFUSALS, type ReexportRefusal } from '../../core/bundle-import/reexport'
import type { ReexportJob, ReexportReply } from './bundle-reexport-protocol'

export type ReexportOutcome =
  | { ok: true; folder: string; signed: boolean }
  | { ok: false; error: ReexportRefusal | 'busy' | 'cancelled' | 'reexport-failed' }

const CANCEL_GRACE_MS = 5_000
/** How long a quit waits for the terminated worker to stop. */
const SHUTDOWN_BOUND_MS = 2_000

export function bundleReexportWorkerPath(dir = __dirname): string {
  const adjacent = path.join(dir, 'bundle-reexport-worker.js')
  return fs.existsSync(adjacent) ? adjacent : path.resolve(dir, '../../../out/main/bundle-reexport-worker.js')
}

/** The two folders a worker reported, if they are the shape reexportView
 *  makes (`<root>/bundle-reexport-…` and `<that>.partial-…`): nothing else is
 *  removed on its word. */
function removeReserved(reserved: { finalDir: string; work: string } | null): void {
  if (!reserved) return
  const { finalDir, work } = reserved
  if (!path.isAbsolute(finalDir) || !path.basename(finalDir).startsWith('bundle-reexport-')) return
  if (path.dirname(work) !== path.dirname(finalDir) || !path.basename(work).startsWith(`${path.basename(finalDir)}.partial-`)) return
  for (const dir of [work, finalDir]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* left; the operator sees the folder */ }
  }
}

export class BundleReexporter {
  private running: { viewDir: string; cancel: () => Promise<void>; kill: () => Promise<void> } | null = null

  constructor(private readonly opts: { workerFile?: string; cancelGraceMs?: number; shutdownBoundMs?: number; log?: (line: string) => void } = {}) {}

  busy(): boolean { return this.running !== null }

  /** The view folder being re-exported now, or null. */
  runningView(): string | null { return this.running?.viewDir ?? null }

  /** Re-export with `job`. Resolves, never rejects. */
  start(job: ReexportJob): Promise<ReexportOutcome> {
    if (this.running) return Promise.resolve({ ok: false, error: 'busy' })
    const cancel = new SharedArrayBuffer(4)
    const flag = new Int32Array(cancel)
    return new Promise((resolve) => {
      let worker: Worker
      try {
        worker = new Worker(this.opts.workerFile ?? bundleReexportWorkerPath(), { workerData: { job, cancel } })
      } catch {
        resolve({ ok: false, error: 'reexport-failed' })
        return
      }
      let reserved: { finalDir: string; work: string } | null = null
      let settled = false
      let grace: ReturnType<typeof setTimeout> | undefined
      let answered!: () => void
      const over = new Promise<void>((done) => { answered = done })
      const finish = (outcome: ReexportOutcome, hard: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(grace)
        this.running = null
        void worker.terminate().then(() => {
          if (hard) removeReserved(reserved)
          if (!outcome.ok) this.opts.log?.(`[bundle-view] a re-export did not finish (${outcome.error})`)
          resolve(outcome)
          answered()
        })
      }
      this.running = {
        viewDir: job.viewDir,
        cancel: () => {
          Atomics.store(flag, 0, 1)
          grace = setTimeout(() => finish({ ok: false, error: 'cancelled' }, true), this.opts.cancelGraceMs ?? CANCEL_GRACE_MS)
          grace.unref?.()
          return over
        },
        // The folders go only once the thread has stopped, so it cannot write
        // into them again; a thread that does not stop in time is left to the
        // process exit, and its folders are removed anyway.
        kill: async () => {
          settled = true
          clearTimeout(grace)
          let bound: ReturnType<typeof setTimeout> | undefined
          await Promise.race([
            worker.terminate().catch(() => 0),
            new Promise<void>((done) => { bound = setTimeout(done, this.opts.shutdownBoundMs ?? SHUTDOWN_BOUND_MS) }),
          ])
          clearTimeout(bound)
          removeReserved(reserved)
          resolve({ ok: false, error: 'cancelled' })
          answered()
        },
      }
      worker.on('message', (reply: ReexportReply) => {
        if (settled || !reply || typeof reply !== 'object') return
        switch (reply.t) {
          case 'reserved': reserved = { finalDir: String(reply.finalDir), work: String(reply.work) }; return
          case 'done': finish({ ok: true, folder: path.basename(String(reply.outDir)), signed: reply.signed === true }, false); return
          // Only a code this app names leaves main.
          case 'refused': finish((REEXPORT_REFUSALS as readonly unknown[]).includes(reply.code) ? { ok: false, error: reply.code } : { ok: false, error: 'reexport-failed' }, false); return
          case 'cancelled': finish({ ok: false, error: 'cancelled' }, false); return
          default: finish({ ok: false, error: 'reexport-failed' }, true)
        }
      })
      worker.on('error', () => finish({ ok: false, error: 'reexport-failed' }, true))
      worker.on('exit', () => finish({ ok: false, error: 'reexport-failed' }, true))
    })
  }

  /** Stop the running re-export. Resolves once it has answered or been
   *  terminated and its folders removed; false when none was running. */
  async cancel(): Promise<boolean> {
    const running = this.running
    if (!running) return false
    await running.cancel()
    return true
  }

  /** The app is quitting: terminate, wait (bounded) for the thread to stop,
   *  then remove its folders. */
  async shutdown(): Promise<void> {
    const running = this.running
    this.running = null
    await running?.kill()
  }
}
