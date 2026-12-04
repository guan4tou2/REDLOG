// The transitional masking step inside `deliver` (Spec 077 plan D33).
//
// Until the masking engine of Phase 4 replaces it, a delivered row carries what
// `redactEventForExport` does today when it is called without a scope: the
// operator's sanitized replacements, the `*_ref` pointers of the fields they
// replaced, and no `rowId`. Only `deliver` calls this file.
//
// Not carried here: the scope mask (`scopeMaskReplacements`,
// `scopeBodyRefsToDrop`), and the operator-information scrub (`scrubPii`),
// which works on written text in `EventFileWriter.write` and stays with the
// writers.
//
// Pure: no database, no file, no clock. It never writes to the row, its `data`
// or the replacements it is given.

// The table stays where its other readers are until the task that deletes that file moves it.
import { BODY_REF_FOR } from '../redact-export'

/** What the operator's sanitize action stored for one row: field → replacement. */
export type Replacements = Readonly<Record<string, unknown>>

/** The row as it leaves. `changed` is whether `data` is a different object,
 *  which is what the export plan counts as sanitized; a row that only lost its
 *  `rowId` is not changed. */
export function applyReplacements<R extends { data: Record<string, unknown>; rowId?: number }>(
  row: R,
  replacements: Replacements
): { row: R; changed: boolean } {
  const fields = Object.keys(replacements)
  let data = row.data
  if (fields.length > 0) {
    data = { ...row.data }
    for (const f of fields) data[f] = replacements[f]
    for (const f of fields) {
      const ref = BODY_REF_FOR[f]
      if (ref && ref in data) delete data[ref]
    }
    if (fields.some((f) => f === 'stdout' || f === 'stderr' || f === 'output_body')) {
      delete data.output_body
      delete data.output_body_ref
    }
  }
  const changed = data !== row.data
  if (row.rowId === undefined && !changed) return { row, changed }
  const { rowId: _rowId, ...rest } = row
  return { row: (changed ? { ...rest, data } : rest) as unknown as R, changed }
}
