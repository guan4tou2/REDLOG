// C3.2(a) PR B1, #315 revision 3: the bundle import, in a process of its own.
//
// The import copies, verifies and builds a database from a bundle that is
// hostile input. It runs in a separate process (an Electron utility process
// in the app, a Node child in tests), not a worker thread: a worker's heap cap
// does not hold for one allocation near the cap, where V8 aborts the whole
// process (measured on Node 22, see the PR), and in a worker that process is
// RedLog's main. Here an abort ends only this process. Main caps its heap with
// --max-old-space-size and reads its exit as a failure.
//
// It is sent one job, answers with the messages in bundle-import-protocol.ts,
// and is ended by main once it has answered. It has its own database handle
// and never sees the open project's.

// First: SQLite reads URI filenames only if this ran before better-sqlite3 loaded.
import '../../core/db/sqlite-uri-env'
import fs from 'node:fs'
import { importBundleFolder, ImportRefused } from '../../core/bundle-import/import'
import type { BundleImportJob, BundleImportReply } from './bundle-import-protocol'

/** Free bytes on the volume of `dir`, or null when it cannot be read. */
function freeBytes(dir: string): number | null {
  try {
    const { bavail, bsize } = fs.statfsSync(dir)
    const bytes = bavail * bsize
    return bsize > 0 && Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null
  } catch { return null }
}

function run(job: BundleImportJob, send: (reply: BundleImportReply) => void): void {
  try {
    const view = importBundleFolder(job.source, job.viewsRoot, {
      projectsRoot: job.projectsRoot,
      id: job.viewId,
      freeBytes,
      onCreated: (id) => send({ t: 'created', id }),
      onProgress: (stage) => {
        send({ t: 'progress', stage })
        if (job._crashAt === stage) process.exit(70)
        if (job._holdAt?.stage === stage) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, job._holdAt.ms)
      }
    })
    send({ t: 'done', id: view.id, category: view.verdict.category, rows: view.lines['events.jsonl'] + view.lines['events_logged.jsonl'], inexact: view.inexact })
  } catch (error) {
    if (error instanceof ImportRefused) send({ t: 'refused', stage: error.stage, reason: error.reason, detail: error.detail })
    else {
      // The log gets the error's kind only: its message can hold a path.
      console.error(`[bundle-import] failed: ${(error as NodeJS.ErrnoException)?.code ?? (error as Error)?.name ?? 'error'}`)
      send({ t: 'failed' })
    }
  }
}

// One job per process; a second message is ignored.
let started = false
const parentPort = (process as unknown as { parentPort?: { on: (e: 'message', fn: (m: { data: BundleImportJob }) => void) => void; postMessage: (m: BundleImportReply) => void } }).parentPort
if (parentPort) {
  parentPort.on('message', (m) => { if (!started) { started = true; run(m.data, (r) => parentPort.postMessage(r)) } })
} else if (process.send) {
  process.on('message', (job: BundleImportJob) => { if (!started) { started = true; run(job, (r) => process.send!(r)) } })
}
