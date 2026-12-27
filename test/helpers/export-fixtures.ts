import fs from 'fs'
import path from 'path'
import { getDB } from '../../src/core/db/index'
import { loadConfig, snapshotScope } from '../../src/core/config'
import { effectiveScopeOf } from '../../src/core/scope-version'

// One statement per SQL per database, not one per row. Preparing a fresh
// statement for every row left ~200k of them behind a large seed, and their
// release (native finalize, most likely) held the event loop for 7–22 s on the
// first yield after the seed: the export perf test counted that as the first
// export's stall. Keyed by the database, so a test that reopens gets new ones.
const insertStatements = new WeakMap<object, Map<string, ReturnType<ReturnType<typeof getDB>['prepare']>>>()
function cachedStatement(sql: string) {
  const db = getDB()
  let statements = insertStatements.get(db)
  if (!statements) insertStatements.set(db, statements = new Map())
  let statement = statements.get(sql)
  if (!statement) statements.set(sql, statement = db.prepare(sql))
  return statement
}

export function addExportEvent(
  table: 'events' | 'events_logged',
  id: string,
  timestamp: number,
  options: { agentType?: string; subtype?: string; data?: Record<string, unknown>; targetId?: string | null; createdAt?: number } = {}
): void {
  const agentType = options.agentType ?? 'shell'
  const subtype = options.subtype ?? 'command_end'
  const data = JSON.stringify({ subtype, ...(options.data ?? {}) })
  cachedStatement(`
    INSERT INTO ${table} (id, timestamp, engagement_id, session_id, operator_id,
      agent_type, subtype, hostname, source_ip, target_id, data, created_at
      ${table === 'events' ? ', hash, prev_hash, signature' : ''})
    VALUES (?, ?, 'eng-1', 's', 'op', ?, ?, '', '', ?, ?, ?
      ${table === 'events' ? ", 'h', 'p', 's'" : ''})
  `).run(id, timestamp, agentType, subtype, options.targetId === undefined ? 'example.test' : options.targetId, data, options.createdAt ?? timestamp)
}

export function addExportAttachment(projectDir: string, relativePath: string, content = 'fixture'): string {
  const filePath = path.join(projectDir, relativePath)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
  return filePath
}

/** The scope version an open writes first (Spec 077 FR-115), as a fixed row:
 *  the effective scope of the project's config.yaml as it is now, so the plan
 *  finds it on the chain and writes none of its own. A golden that hashes a
 *  whole export stays deterministic: the id and the time are given. */
export function addScopeVersion(projectDir: string, id = 'scope-version', timestamp = 999): void {
  const to = effectiveScopeOf(snapshotScope(loadConfig(projectDir)))
  addExportEvent('events', id, timestamp, {
    agentType: 'system', subtype: 'config_changed', targetId: null,
    data: { changed: { 'scope.effective': { from: null, to } }, basis: 'observed', description: 'Config changed: scope.effective (observed)' }
  })
}
