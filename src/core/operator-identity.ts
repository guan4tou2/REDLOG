// What an operator id and an operator name may hold. Pure and free of Node
// imports, so the Settings page checks with the same functions main uses.
//
// The id is stamped on every row as who did it and names this machine's
// signing key file (keys/<id>.key), so it must be safe as ONE path segment on
// every OS. Ids were historically only trimmed, so Unicode letters and inner
// spaces stay valid.
//
// The name is display text: the dashboard, the timeline and the bundle
// manifest's `signedBy.operatorName`. It is not part of any stamp or signature
// check, so it keeps any letters, and only what can make one string read as
// another is refused.

export const OPERATOR_ID_MAX = 128
/** As long as the id may be, so the two never disagree on what fits. */
export const OPERATOR_NAME_MAX = 128

export type OperatorIdProblem = 'empty' | 'long' | 'dots' | 'separator' | 'control' | 'windows' | 'trailing'

export function operatorIdProblem(id: string): OperatorIdProblem | null {
  if (typeof id !== 'string' || id.length === 0) return 'empty'
  if (id.length > OPERATOR_ID_MAX) return 'long'
  if (id === '.' || id === '..') return 'dots'
  if (/[/\\]/.test(id)) return 'separator'
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(id)) return 'control'
  // Invalid in a Windows file name; refused everywhere so a project opened on
  // another OS keeps the same key file.
  if (/[<>:"|?*]/.test(id)) return 'windows'
  if (/[. ]$/.test(id)) return 'trailing'
  return null
}

/** C0 and C1 controls, and the bidi marks, embeddings, overrides and isolates
 *  that make a name display in another order than it is stored. */
// eslint-disable-next-line no-control-regex
const NAME_REFUSED = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/

export function operatorNameProblem(name: string): 'long' | 'control' | null {
  if (typeof name !== 'string') return 'control'
  if ([...name].length > OPERATOR_NAME_MAX) return 'long'
  return NAME_REFUSED.test(name) ? 'control' : null
}
