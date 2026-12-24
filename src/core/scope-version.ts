// Scope versions on the chain (Spec 077 FR-115, plan D25).
//
// The effective scope is what `snapshotScope` makes of a project's config: the
// config's targets with the scope file's entries appended, and the exclusions.
// Each time RedLog sees it change, a chained `system:config_changed` row carries
// the key `scope.effective: {from, to}` and the field `basis`:
//
// - `saved`: an in-app save moved it. The key rides on the save's own audit row
//   (`logConfigDiff` in main/index.ts), built by `scopeEffectiveChange` here.
// - `observed`: the scope on disk is not the last one on the chain (or the chain
//   holds none yet). `observeEffectiveScope` writes a row of its own, with
//   `from` the chain's last `to` (or `null`). main/config-store.ts calls it before
//   a save is applied, main/index.ts when a project is opened, and the export
//   paths before a plan is built. That is how three changes the chain never saw
//   reach it: the scope a project was created with, a hand edit of `config.yaml`
//   while RedLog was closed, and new contents in the scope file. The row is
//   stamped when RedLog saw the change, not when it was made; nothing watches
//   the files (D25).
//
// A version is the row whose `to` is in force, named by that row's `id`. Two
// versions are the same scope when their `hash` is: `scopeHash` over the
// targets and exclusions (`scope-recompute.ts`), the hash the recompute already
// compares. The lists are written whole, never cut: a replay needs all of them.

import type { RedLogConfig, ScopeInForce } from './config'
import { snapshotScope } from './config'
import { getDB } from './db/index'
import { ingestEvent } from './ingest'
import { scopeHash } from './scope-recompute'

/** The key the version rides under in `config_changed.changed`. */
export const SCOPE_EFFECTIVE_KEY = 'scope.effective'

/** One side of a `scope.effective` change: the whole effective scope. */
export interface EffectiveScope {
  hash: string
  targets: string[]
  excludeTargets: string[]
  /** The scope file as it was read: its path, the SHA-256 of its entries and
   *  how many there were (the shape `scope_recomputed.scope_file` has). `null`
   *  when the config names none. An unreadable file has a path, no hash and no
   *  entries. */
  scopeFile: { path: string; sha256: string | null; entries: number } | null
}

export type ScopeVersionBasis = 'saved' | 'observed'

/** A delivery's scope version (FR-116): the `id` of the `config_changed` row
 *  whose `to` was in force, and that scope's hash. `scopeHash` is the hash of
 *  the scope (`scopeHash` in scope-recompute.ts, the `to.hash` of the row), not
 *  the row's chain hash: two deliveries with the same `scopeHash` were judged
 *  against the same scope. */
export interface ScopeVersionRef {
  id: string
  scopeHash: string
}

/** A `config_changed` row that carries a `scope.effective`. */
export interface ScopeVersionRow {
  id: string
  timestamp: number
  basis: ScopeVersionBasis
  from: EffectiveScope | null
  to: EffectiveScope
}

export function effectiveScopeOf(snapshot: ScopeInForce): EffectiveScope {
  return {
    hash: scopeHash(snapshot),
    targets: [...snapshot.targets],
    excludeTargets: [...snapshot.excludeTargets],
    scopeFile: snapshot.scopeFile
      ? { path: snapshot.scopeFile, sha256: snapshot.scopeFileSha256, entries: snapshot.scopeFileEntries }
      : null
  }
}

/** The `scope.effective` of a save from `prev` to `next`, or null when the
 *  effective scope did not move. Reads the scope file, as `snapshotScope` does. */
export function scopeEffectiveChange(prev: RedLogConfig, next: RedLogConfig): { from: EffectiveScope; to: EffectiveScope } | null {
  const from = effectiveScopeOf(snapshotScope(prev))
  const to = effectiveScopeOf(snapshotScope(next))
  return from.hash === to.hash ? null : { from, to }
}

function isEffectiveScope(value: unknown): value is EffectiveScope {
  if (value === null || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v.hash === 'string' && Array.isArray(v.targets) && Array.isArray(v.excludeTargets)
}

/** The row's version, or null when it carries none (an older `config_changed`,
 *  or one whose value this code does not understand). */
function versionOf(row: { id: string; timestamp: number; data: string }): ScopeVersionRow | null {
  let data: unknown
  try { data = JSON.parse(row.data) } catch { return null }
  if (data === null || typeof data !== 'object') return null
  const { changed, basis } = data as { changed?: unknown; basis?: unknown }
  if (changed === null || typeof changed !== 'object') return null
  const change = (changed as Record<string, unknown>)[SCOPE_EFFECTIVE_KEY]
  if (change === null || typeof change !== 'object') return null
  const { from, to } = change as { from?: unknown; to?: unknown }
  if (!isEffectiveScope(to) || (from !== null && !isEffectiveScope(from))) return null
  if (basis !== 'saved' && basis !== 'observed') return null
  return { id: row.id, timestamp: row.timestamp, basis, from: from as EffectiveScope | null, to }
}

/** The `config_changed` rows at or before a chained rowid, newest first: the
 *  only rows a version rides on. */
const CONFIG_CHANGED_SQL = `SELECT id, timestamp, data FROM events WHERE agent_type = 'system' AND subtype = 'config_changed' AND rowid <= ? ORDER BY rowid DESC`

/** The last scope version on the chain at or before `maxRowId` (every row when
 *  omitted), or null when there is none. */
function lastScopeVersion(maxRowId = Number.MAX_SAFE_INTEGER): ScopeVersionRow | null {
  const rows = getDB().prepare(CONFIG_CHANGED_SQL).iterate(maxRowId) as IterableIterator<{ id: string; timestamp: number; data: string }>
  for (const row of rows) {
    const version = versionOf(row)
    if (version) return version
  }
  return null
}

/** Every scope version on the chain at or before `maxRowId` (all of them when
 *  omitted), oldest first (FR-117's replay reads them in this order). Read only. */
export function readScopeVersions(maxRowId = Number.MAX_SAFE_INTEGER): ScopeVersionRow[] {
  const rows = getDB().prepare(CONFIG_CHANGED_SQL).iterate(maxRowId) as IterableIterator<{ id: string; timestamp: number; data: string }>
  const versions: ScopeVersionRow[] = []
  for (const row of rows) {
    const version = versionOf(row)
    if (version) versions.push(version)
  }
  return versions.reverse()
}

/** FR-116: the scope version a delivery's frozen scope belongs to. It is the
 *  version in force at the basis — the last one at or before the chained rowid
 *  — when its `to.hash` is the frozen scope's hash, and `null` otherwise (the
 *  chain holds no version yet, or the scope on disk moved after the last one).
 *  A file delivery refuses `null` (`requireScopeVersion`); an API read carries
 *  it as it is. Read only: it never writes the `observed` row. */
export function scopeVersionAt(chainedMaxRowId: number, scope: { targets: string[]; excludeTargets: string[] }): ScopeVersionRef | null {
  const hash = scopeHash(scope)
  const last = lastScopeVersion(chainedMaxRowId)
  return last && last.to.hash === hash ? { id: last.id, scopeHash: hash } : null
}

/** A file delivery's scope version, or a throw: a file is never made from a
 *  scope the chain does not hold (FR-116). */
export function requireScopeVersion(version: ScopeVersionRef | null): ScopeVersionRef {
  if (!version) throw new Error('scope-not-on-chain')
  return version
}

/** FR-115 item 2: compare the effective scope of `config` (what is on disk) with
 *  the last version on the chain, and when they differ, or the chain has none,
 *  write a `basis: 'observed'` row first. Returns the version in force
 *  afterwards: the row just written, or the last one when nothing moved.
 *
 *  Throws when the row cannot be written; the caller decides what that means
 *  for the work it was about to do. */
export function observeEffectiveScope(config: RedLogConfig, who: { engagementId: string; operatorId: string }): { id: string; hash: string; written: boolean } {
  const to = effectiveScopeOf(snapshotScope(config))
  const last = lastScopeVersion()
  if (last && last.to.hash === to.hash) return { id: last.id, hash: last.to.hash, written: false }
  const ev = ingestEvent('system', {
    subtype: 'config_changed',
    changed: { [SCOPE_EFFECTIVE_KEY]: { from: last?.to ?? null, to } },
    basis: 'observed',
    description: `Config changed: ${SCOPE_EFFECTIVE_KEY} (observed)`
  }, who)
  if (!ev) throw new Error('scope version could not be recorded')
  return { id: ev.id, hash: to.hash, written: true }
}
