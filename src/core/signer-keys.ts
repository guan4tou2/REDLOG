// Spec 073 FR-039 (owner, 2026-12-25): an operator's signing key can change
// over one chain, for example when a project is restored on another computer.
// The operator id stays the same; each public key the operator signed with is
// kept with the period it was valid, and a row is verified against the key that
// was valid at the row's `created_at` (the receipt time RedLog wrote and signed
// it at). The periods are half open: `validFrom` inclusive, `validUntil`
// exclusive; null is unbounded on that side.
//
// An operator with one key, which is every project and every bundle from before
// this change, has one period with both bounds null: every row is checked
// against that key, as before. Both the app's verifiers (chain-anchor.ts,
// bundle-verify.ts) and tools/redlog-verify.py apply this rule.

export interface SignerKey {
  publicKey: string
  validFrom: number | null
  validUntil: number | null
}

/** The key valid at `at`, or null when no period covers it. */
export function signerKeyAt(keys: readonly SignerKey[], at: number): string | null {
  for (const k of keys) {
    if ((k.validFrom === null || at >= k.validFrom) && (k.validUntil === null || at < k.validUntil)) return k.publicKey
  }
  return null
}

const bound = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isSafeInteger(v))

/** `operators.json`'s `signerKeys`, or a reason it is not one. Periods must not
 *  overlap, so no row can be valid under two keys. */
export function parseSignerKeys(value: unknown): SignerKey[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) return { error: 'signerKeys must be a non-empty list' }
  const keys: SignerKey[] = []
  for (const k of value) {
    if (!k || typeof k !== 'object') return { error: 'signerKeys entry is not an object' }
    const { publicKey, validFrom, validUntil } = k as Record<string, unknown>
    if (typeof publicKey !== 'string' || publicKey === '' || !bound(validFrom) || !bound(validUntil)) return { error: 'signerKeys entry is malformed' }
    if (validFrom !== null && validUntil !== null && validUntil <= validFrom) return { error: 'signerKeys period ends before it starts' }
    keys.push({ publicKey, validFrom, validUntil })
  }
  const sorted = [...keys].sort((a, b) => (a.validFrom ?? -Infinity) - (b.validFrom ?? -Infinity))
  for (let i = 1; i < sorted.length; i++) {
    const before = sorted[i - 1].validUntil
    const from = sorted[i].validFrom
    if (before === null || from === null || from < before) return { error: 'signerKeys periods overlap' }
  }
  return keys
}
