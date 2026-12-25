// Spec 073 FR-031. The name of the marker file and the error every write path
// throws for an archived project. No Node imports: config.ts reaches the
// renderer, and the file checks themselves live in project-archive.ts.
export const ARCHIVE_MARKER = 'ARCHIVED'

/** Thrown by every write path that finds the project archived. */
export class ProjectArchivedError extends Error {
  readonly code = 'project-archived'
  constructor(what: string) {
    super(`project-archived: ${what} refused, the project is archived`)
    this.name = 'ProjectArchivedError'
  }
}
