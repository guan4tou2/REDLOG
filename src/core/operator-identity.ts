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

/** C0 and C1 controls; the bidi marks (U+061C, U+200E/F), embeddings,
 *  overrides and isolates that make text display in another order than it is
 *  stored; and the zero-width characters (U+200B to U+200D, U+FEFF) that make
 *  two different strings look the same. Written as escapes: the characters
 *  themselves would be invisible in this file. */
// eslint-disable-next-line no-control-regex
const LOOKS_LIKE_OTHER_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/
const LOOKS_LIKE_OTHER_TEXT_ALL = new RegExp(LOOKS_LIKE_OTHER_TEXT.source, 'g')

/** Windows reserves these as device names, with or without an extension and
 *  in any case: `nul.txt` cannot be a file either, so `keys/<id>.key` could
 *  not be written. */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

export type NewOperatorIdProblem = OperatorIdProblem | 'device' | 'invisible'

/** The stricter rule for an id being set now (the page and a config save).
 *  `operatorIdProblem` stays the rule for an id already in use, so a project
 *  whose id predates this keeps its key file and its signatures. */
export function newOperatorIdProblem(id: string): NewOperatorIdProblem | null {
  const base = operatorIdProblem(id)
  if (base) return base
  if (WINDOWS_DEVICE.test(id)) return 'device'
  return LOOKS_LIKE_OTHER_TEXT.test(id) ? 'invisible' : null
}

export function operatorNameProblem(name: string): 'long' | 'control' | null {
  if (typeof name !== 'string') return 'control'
  if ([...name].length > OPERATOR_NAME_MAX) return 'long'
  return LOOKS_LIKE_OTHER_TEXT.test(name) ? 'control' : null
}

/** A name read from a file this page did not write (a hand-edited or restored
 *  config.yaml), made fit for the operators table and the bundle's signedBy:
 *  the refused characters removed, and cut at the cap. Opening a project must
 *  not fail on its display name, so this cleans rather than refuses. */
export function cleanOperatorName(name: string): string {
  const stripped = typeof name === 'string' ? name.replace(LOOKS_LIKE_OTHER_TEXT_ALL, '') : ''
  const chars = [...stripped]
  return chars.length > OPERATOR_NAME_MAX ? chars.slice(0, OPERATOR_NAME_MAX).join('') : stripped
}
