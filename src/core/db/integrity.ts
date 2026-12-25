// Spec 073 FR-039a (owner, 2026-12-25): the database check on every open.
//
// `PRAGMA quick_check` runs before anything else reads or writes the file. A
// damaged database is not opened and nothing in it is changed; the one change
// made in place is REINDEX, and only when every problem quick_check names is
// inside an index (an index holds no evidence: it is rebuilt from the table
// rows). Anything else is left to recovery into a copy (project-recover.ts),
// which never writes to the original.
//
// The cost is the whole file read once. Measured locally (macOS, Apple
// silicon, SSD, SQLite 3.54) on a 1.8 GB synthetic database of 1,000,000 rows:
// quick_check took 8.5-13.1 s with the default cache, 4.6 s with the cache and
// memory map set as below; a 36 MB database (20,000 rows) takes about 0.1 s.

import fs from 'fs'
import path from 'path'
import type Database from 'better-sqlite3'
import { dbDamagedMessage } from '../db-damaged'

/** Appended to, one JSON line per in-place repair: when, what quick_check said
 *  before and after, and which indexes were rebuilt. */
export const INTEGRITY_LOG = 'integrity-log.jsonl'

const HEADER = '*** in database main ***'
/** quick_check's problems, without its header line; empty when it says ok.
 *  A database too damaged to check at all gives the error SQLite raised. */
export function quickCheck(handle: Database.Database): string[] {
  const cache = handle.pragma('cache_size', { simple: true })
  try {
    // Read once, in large pieces: 4.6 s instead of 8.5-13 s on 1.8 GB.
    handle.pragma('cache_size = -262144')
    handle.pragma('mmap_size = 2147483648')
    const rows = handle.pragma('quick_check') as Array<{ quick_check: string }>
    const lines = rows.flatMap((r) => r.quick_check.split('\n')).filter((l) => l !== '' && l !== HEADER)
    return lines.length === 1 && lines[0] === 'ok' ? [] : lines
  } catch (error) {
    return [`${(error as { code?: string }).code ?? 'error'}: ${(error as Error).message}`]
  } finally {
    try { handle.pragma('mmap_size = 0'); handle.pragma(`cache_size = ${Number(cache)}`) } catch { /* the handle is closed by the caller */ }
  }
}

/** The indexes the problems are in, or null when any problem is outside an
 *  index (a table, the free list, a page no tree uses, or the schema). */
export function damagedIndexes(handle: Database.Database, problems: string[]): string[] | null {
  if (problems.length === 0) return null
  let roots: Map<number, { type: string; name: string }>
  try {
    roots = new Map((handle.prepare(`SELECT type, name, rootpage FROM sqlite_schema WHERE rootpage > 0`).all() as Array<{ type: string; name: string; rootpage: number }>)
      .map((r) => [r.rootpage, { type: r.type, name: r.name }]))
  } catch { return null }
  const names = new Set<string>()
  const indexPages = new Set<number>()
  const pageLines: number[] = []
  for (const line of problems) {
    const m = /^Tree (\d+) page (\d+)/.exec(line)
    if (m) {
      const tree = roots.get(Number(m[1]))
      if (!tree || tree.type !== 'index') return null
      names.add(tree.name)
      indexPages.add(Number(m[2]))
      continue
    }
    // A problem about one page ("Multiple uses for byte 3019 of page 202")
    // counts only if a line above placed that page in an index.
    const page = /^(?:Multiple uses for byte \d+ of page|Fragmentation of \d+ bytes reported as \d+ on page) (\d+)$/.exec(line)
    if (!page) return null
    pageLines.push(Number(page[1]))
  }
  if (names.size === 0 || pageLines.some((p) => !indexPages.has(p))) return null
  return [...names].sort()
}

export type OpenCheck = { ok: true; reindexed: string[] }

/** On a just-opened handle, before any other statement. Throws a
 *  `dbDamagedMessage` error when the database is damaged and REINDEX, allowed
 *  only on a writable handle, does not make quick_check say ok. */
export function checkOnOpen(handle: Database.Database, projectDir: string, now: () => number = Date.now): OpenCheck {
  const before = quickCheck(handle)
  if (before.length === 0) return { ok: true, reindexed: [] }
  const indexes = handle.readonly ? null : damagedIndexes(handle, before)
  if (!indexes) throw new Error(dbDamagedMessage(summary(before)))
  let after: string[]
  try {
    for (const name of indexes) handle.exec(`REINDEX "${name.replace(/"/g, '""')}"`)
    after = quickCheck(handle)
  } catch (error) {
    after = [`${(error as { code?: string }).code ?? 'error'}: ${(error as Error).message}`]
  }
  const entry = { at: now(), action: 'reindex', indexes, before: before.slice(0, 20), problems: before.length, after: after.slice(0, 20), ok: after.length === 0 }
  fs.appendFileSync(path.join(projectDir, INTEGRITY_LOG), JSON.stringify(entry) + '\n', { mode: 0o600 })
  if (after.length > 0) throw new Error(dbDamagedMessage(summary(after)))
  return { ok: true, reindexed: indexes }
}

function summary(problems: string[]): string {
  const more = problems.length > 3 ? ` (and ${problems.length - 3} more)` : ''
  return `timeline.db failed its integrity check: ${problems.slice(0, 3).join('; ')}${more}`
}
