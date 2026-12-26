// Spec 073 FR-039. What a restore's staging folder is named, in the projects
// folder, until it is renamed to the project's id. Never a project: an id has
// no dot. Its own file so that project-manager.ts, which lists the folders,
// need not load project-backup.ts and the database module with it.
export const RESTORE_STAGING_PREFIX = '.restore-'
