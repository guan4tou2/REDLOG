// Shared by main, preload and the renderer (#179).
//
// The one answer an IPC handler gives when the project it was asked about is
// not the open one: the renderer named another project, or the project changed
// while the handler ran. It is the same literal as Spec 074's `ReadFailure`
// and the export plan's claim, so a renderer that already reads
// `{ ok: false, error: 'project-changed' }` from one of those reads it here too.
//
// An envelope rather than a throw or a `null`: a thrown error reaches the
// renderer as the text "Error invoking remote method '…': Error: …" and its
// type is lost, and `null` or `false` cannot be told apart from "not found" or
// "refused". This value survives the structured clone and narrows by type.

export interface ProjectChanged {
  readonly ok: false
  readonly error: 'project-changed'
}

export const PROJECT_CHANGED: ProjectChanged = Object.freeze({ ok: false, error: 'project-changed' })

export function isProjectChanged(value: unknown): value is ProjectChanged {
  return typeof value === 'object' && value !== null
    && (value as { ok?: unknown }).ok === false && (value as { error?: unknown }).error === 'project-changed'
}

/** For a renderer read that has no answer of its own for a project change:
 *  the value, or a thrown `Error('project-changed')` that its read state shows
 *  as a failed read, as it did before the answer had a type. */
export function unlessProjectChanged<T>(value: T | ProjectChanged): T {
  if (isProjectChanged(value)) throw new Error(value.error)
  return value
}
