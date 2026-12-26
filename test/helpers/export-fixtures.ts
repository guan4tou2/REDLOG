import fs from 'fs'
import path from 'path'
import { getDB } from '../../src/core/db/index'
import { loadConfig, snapshotScope } from '../../src/core/config'
import { effectiveScopeOf } from '../../src/core/scope-version'

export function addExportEvent(
  table: 'events' | 'events_logged',
  id: string,
  timestamp: number,
  options: { agentType?: string; subtype?: string; data?: Record<string, unknown>; targetId?: string | null; createdAt?: number } = {}
): void {
  const agentType = options.agentType ?? 'shell'
  const subtype = options.subtype ?? 'command_end'
  const data = JSON.stringify({ subtype, ...(options.data ?? {}) })
  getDB().prepare(`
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
