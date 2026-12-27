// C3.2(a) PR B2d-2: re-export a bundle view off the main thread.
// The view's database is opened read-only here (its loot values), then
// reexportView writes the new bundle into the folder main was given. The
// worker writes no project or view database. Cancel is a flag main sets in
// shared memory; reexportView checks it between lines and removes what it
// made before it answers.

// First: SQLite reads URI filenames only if this ran before better-sqlite3 loaded.
import '../../core/db/sqlite-uri-env'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { openReadonlyProjectDB, closeDB } from '../../core/db/index'
import { ViewFiles } from '../../core/bundle-import/resolver'
import { reexportView, viewLootValues, ReexportRefused } from '../../core/bundle-import/reexport'
import type { ReexportJob, ReexportReply } from './bundle-reexport-protocol'

const { job, cancel } = workerData as { job: ReexportJob; cancel: SharedArrayBuffer }
const flag = new Int32Array(cancel)
class Cancelled extends Error {}
const post = (reply: ReexportReply): void => { parentPort!.postMessage(reply) }

try {
  const files = ViewFiles.open(job.viewDir)
  if (!files) throw new ReexportRefused('view-unreadable')
  let lootValues: string[]
  openReadonlyProjectDB(path.join(job.viewDir, 'project'), files.manifestEngagement ?? 'view', { archived: true, view: true, viewFiles: files })
  try { lootValues = viewLootValues() } finally { closeDB() }
  const done = reexportView({
    ...job,
    lootValues,
    checkCancelled: () => { if (Atomics.load(flag, 0) !== 0) throw new Cancelled() },
    onReserved: (paths) => post({ t: 'reserved', ...paths }),
  })
  post({ t: 'done', outDir: done.outDir, signed: done.signed, remasked: done.remasked })
} catch (e) {
  if (e instanceof Cancelled) post({ t: 'cancelled' })
  else if (e instanceof ReexportRefused) post({ t: 'refused', code: e.code })
  // Anything else carries a message that can name a path: not sent.
  else post({ t: 'failed' })
}
