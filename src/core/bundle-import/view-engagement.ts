// C3.2(a) PR B2b: which engagement a bundle view opens as.
//
// The app's reads filter by the open engagement (evidence-content, source
// sessions and others). A view takes its engagement from its own rows, so
// they all show: exactly one engagement id across `events` and
// `events_logged`, equal to the one the verified manifest names. Anything
// else (several ids, or rows that do not carry the manifest's) refuses the
// view as `mixed-engagements`; a view of several engagements is on the
// backlog. A bundle with no rows opens as the manifest's engagement.
//
// The id is used as a bound SQL parameter only: the view's database is
// read-only, so it is never written, and no path is ever made from it.

import '../db/sqlite-uri-env'
import Database from 'better-sqlite3'
import path from 'node:path'
import { archivedOpenTarget } from '../db/sqlite-uri'

/** The engagement ids a view may open as: no `..`, and no leading `.` or `:`. */
const ENGAGEMENT_ID = /^(?![.:])(?!.*\.\.)[A-Za-z0-9._:-]{1,128}$/

export type ViewEngagement = { ok: true; engagementId: string } | { ok: false; error: 'mixed-engagements' }

export function viewEngagement(projectDir: string, manifestEngagement: string | null, fallback: string): ViewEngagement {
  const db = new Database(archivedOpenTarget(path.join(projectDir, 'timeline.db')), { readonly: true, fileMustExist: true })
  let ids: Array<{ e: unknown }>
  try {
    ids = db.prepare(`SELECT DISTINCT engagement_id AS e FROM (
      SELECT engagement_id FROM events UNION ALL SELECT engagement_id FROM events_logged) LIMIT 2`).all() as Array<{ e: unknown }>
  } finally { db.close() }
  const named = typeof manifestEngagement === 'string' && ENGAGEMENT_ID.test(manifestEngagement) ? manifestEngagement : null
  if (ids.length === 0) return { ok: true, engagementId: named ?? fallback }
  if (ids.length === 1 && named !== null && ids[0].e === named) return { ok: true, engagementId: named }
  return { ok: false, error: 'mixed-engagements' }
}

/** What the operator reads when a view is refused for this (gap 5's rules apply at the caller). */
export const MIXED_ENGAGEMENTS_PROBLEM =
  'This bundle holds rows of more than one engagement, or rows of an engagement its manifest does not name. A view shows one engagement, so this bundle cannot be opened as a view.'
