// C3.2(a) PR B1, #315 revision 3: run one bundle import at a time in its own
// process, report its stages, and stop it.
//
// A stop (Cancel, a process that crashed or ran out of memory) leaves no view
// behind: the process is killed and its exit awaited, the folder it said it made is
// deleted, and then every unfinished view under the root is swept. Only one
// import runs at a time, so that sweep can only reach this import's folder.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { sweepUnfinishedViews, type ImportProgress } from '../../core/bundle-import/import'
import { bundleText } from '../../core/bundle-import/sanitize'
import type { ImportStage, RefusalReason } from '../../core/bundle-import/refusal'
import { parseImportReply, type BundleImportJob } from './bundle-import-protocol'

/** #315 gap 1: the import process's heap, in MB. */
const HEAP_MB = 1024
/** An import that has not answered by then is stopped. 2 GiB is the cap on
 *  what it copies; this leaves a slow disk room. */
const TIMEOUT_MS = 30 * 60_000
/** A refusal's detail as it reaches the renderer, at most. */
const DETAIL_CHARS = 4000

export type BundleImportOutcome =
  | { ok: true; id: string; category: string; rows: number; inexact: number }
  /** A rule refused the bundle: `detail` went through bundleText. */
  | { ok: false; error: 'refused'; stage: ImportStage; reason: RefusalReason; detail: string }
  | { ok: false; error: 'cancelled' }
  /** Anything else, said without detail: a message could name a path. */
  | { ok: false; error: 'import-failed' }

/** The import process, as main sees it: Electron's UtilityProcess in the
 *  app, a Node ChildProcess in tests (test/helpers/import-process.ts). */
export interface ImportProcess {
  send: (job: BundleImportJob) => void
  /** Every message, unchecked: the importer parses each one. */
  onMessage: (fn: (message: unknown) => void) => void
  /** Called once, however it ended. */
  onExit: (fn: () => void) => void
  kill: () => void
}

export type SpawnImportProcess = (file: string, heapMb: number) => ImportProcess

export function bundleImportWorkerPath(dir = __dirname): string {
  const adjacent = path.join(dir, 'bundle-import-worker.js')
  return fs.existsSync(adjacent) ? adjacent : path.resolve(dir, '../../../out/main/bundle-import-worker.js')
}

export class BundleImporter {
  private running: { cancel: () => Promise<void>; kill: () => void } | null = null

  constructor(private readonly opts: {
    viewsRoot: string
    projectsRoot: string
    /** How the import process is started: an Electron utility process in
     *  the app (index.ts), a Node child in tests. */
    spawn: SpawnImportProcess
    workerFile?: string
    heapMb?: number
    timeoutMs?: number
    /** Test seams passed to the process (bundle-import-protocol.ts). */
    _job?: Pick<BundleImportJob, '_holdAt' | '_crashAt'>
  }) {}

  busy(): boolean { return this.running !== null }

  /** Import `source`. Resolves, never rejects. */
  start(source: string, onProgress: (stage: ImportProgress) => void = () => {}): Promise<BundleImportOutcome> {
    if (this.running) return Promise.resolve({ ok: false, error: 'import-failed' })
    // Main names the view, so a stop deletes the folder main chose, whatever
    // the process says.
    const viewId = crypto.randomUUID()
    const job: BundleImportJob = { viewId, source, viewsRoot: this.opts.viewsRoot, projectsRoot: this.opts.projectsRoot, ...this.opts._job }
    return new Promise((resolve) => {
      let settled = false
      let child: ImportProcess
      let exited!: Promise<void>
      // Kill, wait for the process to be gone, then delete what this import
      // made. Awaited before the outcome, so nothing of it is left when the
      // caller hears.
      let timer: ReturnType<typeof setTimeout> | undefined
      const stop = async (outcome: BundleImportOutcome): Promise<void> => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.kill()
        await exited
        this.cleanUp(viewId)
        this.running = null
        resolve(outcome)
      }
      const finish = (outcome: BundleImportOutcome): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.kill()
        this.running = null
        resolve(outcome)
      }
      try {
        child = this.opts.spawn(this.opts.workerFile ?? bundleImportWorkerPath(), this.opts.heapMb ?? HEAP_MB)
      } catch {
        resolve({ ok: false, error: 'import-failed' })
        return
      }
      this.running = {
        cancel: () => stop({ ok: false, error: 'cancelled' }),
        // The app is quitting and cannot wait: kill now, delete what can be
        // deleted now; the next start's sweep takes the rest.
        kill: () => { settled = true; clearTimeout(timer); child.kill(); try { this.cleanUp(viewId) } catch { /* the sweep at the next start */ } }
      }
      timer = setTimeout(() => { void stop({ ok: false, error: 'import-failed' }) }, this.opts.timeoutMs ?? TIMEOUT_MS)
      timer.unref?.()
      exited = new Promise((done) => child.onExit(() => {
        done()
        // Out of memory, a crash, or an exit with no answer.
        void stop({ ok: false, error: 'import-failed' })
      }))
      child.onMessage((message) => {
        if (settled) return
        // Exactly the protocol, naming the view main chose, or the import has failed.
        const reply = parseImportReply(message)
        if (!reply || ((reply.t === 'created' || reply.t === 'done') && reply.id !== viewId)) { void stop({ ok: false, error: 'import-failed' }); return }
        switch (reply.t) {
          // Main already knows the folder: the stop deletes viewId either way.
          case 'created': return
          case 'progress': onProgress(reply.stage); return
          case 'done': finish({ ok: true, id: reply.id, category: reply.category, rows: reply.rows, inexact: reply.inexact }); return
          // The process deleted its folder itself; the sweep is a second net.
          // The detail went through bundleText in the process; again here,
          // capped, before it leaves main.
          case 'refused': void stop({ ok: false, error: 'refused', stage: reply.stage, reason: reply.reason, detail: bundleText(reply.detail, DETAIL_CHARS) }); return
          case 'failed': void stop({ ok: false, error: 'import-failed' })
        }
      })
      child.send(job)
    })
  }

  /** Stop the running import. Resolves once its folder is gone; false when
   *  none was running. */
  async cancel(): Promise<boolean> {
    const running = this.running
    if (!running) return false
    await running.cancel()
    return true
  }

  /** The app is quitting: kill the running import without waiting. */
  shutdown(): void {
    this.running?.kill()
    this.running = null
  }

  private cleanUp(viewId: string): void {
    fs.rmSync(path.join(this.opts.viewsRoot, viewId), { recursive: true, force: true })
    sweepUnfinishedViews(this.opts.viewsRoot)
  }
}
