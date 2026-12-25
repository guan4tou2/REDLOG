// Spec 073 FR-039a: the open-time check, run in the integrity worker.
//
// The open waits for it: nothing reads or writes the database, and the API,
// hooks and capture do not start, until it passes. Cancel ends the worker
// while it only reads; once it has been told to REINDEX it runs to its end,
// so the repair and its log line are not cut apart, and the open is still
// not made.

import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { IntegrityCommand, IntegrityJob, IntegrityReply } from './integrity-protocol'

export type CheckPhase = 'checking' | 'repairing'

/** `passed`: open without checking again. `unavailable`: the worker could not
 *  check (it did not start, or failed before any write); the open runs the
 *  check in-process as it did before the worker. */
export type CheckOutcome =
  | { kind: 'passed'; reindexed: boolean }
  | { kind: 'refused'; message: string }
  /** `repaired`: Cancel came after REINDEX had begun; it ran to its end and is logged. */
  | { kind: 'cancelled'; repaired: boolean }
  | { kind: 'unavailable'; reason: string }

export function integrityWorkerPath(dir = __dirname): string {
  const adjacent = path.join(dir, 'integrity-worker.js')
  return fs.existsSync(adjacent) ? adjacent : path.resolve(dir, '../../../out/main/integrity-worker.js')
}

export function checkProjectDatabase(
  job: IntegrityJob,
  options: { signal: AbortSignal; onPhase?: (phase: CheckPhase) => void; workerFile?: string }
): Promise<CheckOutcome> {
  const { signal, onPhase } = options
  if (signal.aborted) return Promise.resolve({ kind: 'cancelled', repaired: false })
  return new Promise((resolve) => {
    let worker: Worker
    try {
      worker = new Worker(options.workerFile ?? integrityWorkerPath(), { workerData: job })
    } catch (error) {
      resolve({ kind: 'unavailable', reason: (error as Error).message })
      return
    }
    let repairing = false
    let cancelled = false
    let settled = false
    const finish = (outcome: CheckOutcome): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      // The worker has answered (or is being stopped): it has no more to do.
      void worker.terminate()
      // A cancel during a repair still reports a refused one.
      resolve(cancelled && outcome.kind === 'passed' ? { kind: 'cancelled', repaired: outcome.reindexed } : outcome)
    }
    function onAbort(): void {
      cancelled = true
      // Reading only: stop it now. Repairing: let it finish and log.
      if (!repairing) finish({ kind: 'cancelled', repaired: false })
    }
    signal.addEventListener('abort', onAbort)
    onPhase?.('checking')
    worker.on('message', (reply: IntegrityReply) => {
      if (settled) return
      switch (reply.t) {
        case 'repair':
          repairing = true
          onPhase?.('repairing')
          worker.postMessage({ t: 'go' } satisfies IntegrityCommand)
          return
        case 'done': finish({ kind: 'passed', reindexed: reply.outcome === 'reindexed' }); return
        case 'refused': finish({ kind: 'refused', message: reply.message }); return
        case 'failed':
          finish(repairing ? { kind: 'refused', message: `the database repair did not finish: ${reply.message}` } : { kind: 'unavailable', reason: reply.message })
      }
    })
    worker.on('error', (error: Error) => {
      finish(repairing ? { kind: 'refused', message: `the database repair did not finish: ${error.message}` } : { kind: 'unavailable', reason: error.message })
    })
    worker.on('exit', (code) => {
      finish(repairing ? { kind: 'refused', message: `the database repair did not finish (worker exit ${code})` } : { kind: 'unavailable', reason: `worker exit ${code}` })
    })
  })
}
