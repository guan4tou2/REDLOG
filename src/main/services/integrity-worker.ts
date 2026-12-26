// Spec 073 FR-039a: the open-time database check, off the main process.
//
// quick_check reads the whole file (4.6 s on 1.8 GB); in main it froze the
// window for that long. The worker checks on a read-only handle, so the check
// writes nothing (not even a WAL checkpoint on close), and asks main before
// REINDEX, the one write, which it makes on a writable handle opened for it.
// It closes its handles before it answers, so main opens the file after it.

// First: SQLite reads URI filenames only if this ran before better-sqlite3 loaded.
import '../../core/db/sqlite-uri-env'
import fs from 'node:fs'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import Database from 'better-sqlite3'
import { planCheck, repairIndexes } from '../../core/db/integrity'
import { archivedOpenTarget } from '../../core/db/sqlite-uri'
import { isProjectArchived } from '../../core/project-archive'
import type { IntegrityCommand, IntegrityJob, IntegrityReply } from './integrity-protocol'

const hold = (ms: number): Promise<void> => ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()

async function run(port: NonNullable<typeof parentPort>, job: IntegrityJob): Promise<IntegrityReply> {
  const dbPath = path.join(job.projectDir, 'timeline.db')
  // A project without a database yet: the open creates an empty one.
  if (!fs.existsSync(dbPath)) return { t: 'done', outcome: 'no-database' }
  await hold(job.holdMs)
  // An archived project's check creates no file either (FR-032): no writer has
  // it open, so the open can be immutable (sqlite-uri.ts).
  const archived = job.readOnly && isProjectArchived(job.projectDir)
  let handle = new Database(archived ? archivedOpenTarget(dbPath) : dbPath, { readonly: true, fileMustExist: true })
  try {
    const plan = planCheck(handle, !job.readOnly)
    if (plan.kind === 'sound') return { t: 'done', outcome: 'sound' }
    if (plan.kind === 'refuse') return { t: 'refused', message: plan.message }
    const go = new Promise<void>((resolve) => port.once('message', (command: IntegrityCommand) => { if (command.t === 'go') resolve() }))
    port.postMessage({ t: 'repair', indexes: plan.indexes } satisfies IntegrityReply)
    await go
    await hold(job.holdMs)
    handle.close()
    handle = new Database(dbPath, { fileMustExist: true })
    // Past `go` every failure refuses the open, the log line not written too:
    // main does not fall back to checking again in-process.
    try { repairIndexes(handle, job.projectDir, plan) } catch (error) { return { t: 'refused', message: error instanceof Error ? error.message : String(error) } }
    return { t: 'done', outcome: 'reindexed' }
  } finally {
    handle.close()
  }
}

if (parentPort) {
  const port = parentPort
  void run(port, workerData as IntegrityJob).then(
    (reply) => port.postMessage(reply),
    (error: unknown) => port.postMessage({ t: 'failed', message: error instanceof Error ? error.message : String(error) } satisfies IntegrityReply)
  )
}
