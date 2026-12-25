// Damage a project database on purpose, for the Spec 073 FR-039a tests.

import fs from 'node:fs'
import Database from 'better-sqlite3'
import { quickCheck } from '../../src/core/db/integrity'

/** Overwrite part of the `nth` leaf page of a table or index. A table page's
 *  header goes (its rows can no longer be read); an index page gets junk in
 *  its cells (quick_check names the tree). */
export function damage(dbPath: string, name: string, nth: number, offset = name === 'events' ? 0 : 100): number {
  const d = new Database(dbPath, { readonly: true })
  const pages = d.prepare(`SELECT pageno FROM dbstat WHERE name = ? AND pagetype = 'leaf' ORDER BY pageno`).all(name) as Array<{ pageno: number }>
  const size = d.pragma('page_size', { simple: true }) as number
  d.close()
  const page = pages[nth].pageno
  const fd = fs.openSync(dbPath, 'r+')
  try { fs.writeSync(fd, Buffer.alloc(200, 0xa5), 0, 200, (page - 1) * size + offset) } finally { fs.closeSync(fd) }
  return page
}

/** An index leaf page whose damage REINDEX can undo. Not every one can: a
 *  REINDEX first clears the old tree, and clearing reads its cells, so junk in
 *  a cell (rather than in the cell pointers) fails it. Measured on 15 pages of
 *  a 20,000-row database: 14 of 15 undone with the pointers overwritten, 0 of
 *  15 with junk in the cells. */
export function damageIndexRepairably(dbPath: string): void {
  for (let nth = 0; nth < 8; nth++) {
    const probe = `${dbPath}.probe`
    fs.copyFileSync(dbPath, probe)
    damage(probe, 'idx_events_ts', nth)
    const d = new Database(probe)
    let healed = false
    try { d.exec('REINDEX idx_events_ts'); healed = quickCheck(d).length === 0 } catch { healed = false } finally { d.close() }
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(probe + suffix, { force: true })
    if (healed) { damage(dbPath, 'idx_events_ts', nth); return }
  }
  throw new Error('no index page here is one REINDEX undoes')
}
