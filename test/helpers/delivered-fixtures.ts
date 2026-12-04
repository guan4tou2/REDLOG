import fs from 'fs'
import path from 'path'
// No database import: a file that gates on better-sqlite3 imports this statically.

/** The one target the rows of a direct-bundle fixture name, and the scope that
 *  covers it. `deliver` judges a row by the target ingest stamped on it and the
 *  project's scope, so a row without both is withheld as unanswered. */
export const DELIVERED_TARGET = 'client.example'

export function writeProjectScope(projectDir: string, engagementId: string, ...targets: string[]): void {
  const list = targets.length > 0 ? targets : [DELIVERED_TARGET]
  fs.writeFileSync(path.join(projectDir, 'config.yaml'),
    ['engagement:', `  id: ${engagementId}`, 'scope:', '  targets:', ...list.map((t) => `    - '${t}'`)].join('\n'))
}

/** `insertEvent` for a row `deliver` answers: stamped with a determined target
 *  and filed under `DELIVERED_TARGET` unless the call names another. */
export function deliverableInsert<O, R>(
  insertEvent: (type: string, data: Record<string, unknown>, opts: O) => R
): (type: string, data: Record<string, unknown>, opts?: Partial<O>) => R {
  return (type, data, opts = {}) =>
    insertEvent(type, { _ingest: { target_via: 'explicit' }, ...data }, { targetId: DELIVERED_TARGET, ...opts } as O)
}

/** The options of a direct `exportBundle` call that has `deliver` judge rows by
 *  `targets` (default: `DELIVERED_TARGET`) and nothing else: the scope a caller
 *  hands over is the project's as the session holds it, and a call that gives
 *  none leaves every row with a target unanswered. */
export function directScope(...targets: string[]): { scope: { targets: string[]; excludeTargets: string[] }} {
  return { scope: { targets: targets.length > 0 ? targets : [DELIVERED_TARGET], excludeTargets: [] } }
}
