// Spec 073 FR-039a (owner, 2026-12-25): the one fact about a damaged project
// database that crosses IPC. Electron keeps only an error's message, so the
// renderer recognises the refusal by this tag, as it does config-invalid.ts's.
// Kept out of db/integrity.ts because the renderer cannot import a module that
// uses fs or SQLite.

export const DB_DAMAGED_TAG = '[db-damaged]'

export function dbDamagedMessage(detail: string): string {
  return `${DB_DAMAGED_TAG} ${detail}`
}

/** True when a failed open's message is the damaged-database refusal. */
export function isDbDamaged(message: string): boolean {
  return message.includes(DB_DAMAGED_TAG)
}
