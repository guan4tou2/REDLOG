// Spec 074 T045: the heavy query worker writes the body index. These helpers
// drive a real ProjectQueryService (out/main/query-worker.js, so build first)
// from a test that plays main: the index's reader.
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import type { Worker } from 'node:worker_threads'
import { httpBodyIndexProgress } from '../../src/core/http-body-index'
import type { ProjectQueryService } from '../../src/main/services/query-service'

export const indexFile = (dir: string): string => path.join(dir, 'http-body-index.db')

/** Wait until `done()` holds, or fail after `ms`. */
export async function until(done: () => boolean, ms = 30_000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/** The worker's catch-up has reached every source row main can see. */
export const caughtUp = (dir: string): boolean => fs.existsSync(indexFile(dir)) && httpBodyIndexProgress(dir).rows === 0

/** Read the index file through a connection of its own. */
export function readIndex<T>(dir: string, read: (db: Database.Database) => T): T {
  const db = new Database(indexFile(dir), { readonly: true })
  try { return read(db) } finally { db.close() }
}

/** The refs of one saved body, as the shared index holds them. */
export const refStatuses = (dir: string, sha256: string): string[] =>
  readIndex(dir, db => (db.prepare('SELECT status FROM body_event_refs WHERE sha256=? ORDER BY status').all(sha256) as { status: string }[]).map(r => r.status))

/** The heavy lane's worker, to end it as a crash would. */
export function heavyWorker(service: ProjectQueryService): Worker {
  const open = (service as unknown as { open: { lanes: { heavy: { worker: Worker | null } } } | null }).open
  const worker = open?.lanes.heavy.worker
  if (!worker) throw new Error('no heavy worker')
  return worker
}

/** Whether the heavy lane is waiting to start its worker again. */
export function heavyRestarting(service: ProjectQueryService): boolean {
  const open = (service as unknown as { open: { lanes: { heavy: { retry: unknown } } } | null }).open
  return Boolean(open?.lanes.heavy.retry)
}
