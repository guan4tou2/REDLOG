// Spec 073 FR-039 (owner, 2026-12-25): an operator's signing key can change
// over one chain, for example when a project is restored on another computer.
// The operator id stays the same.
//
// The chain is the only authority for a change. A change is a chained
// `system:signing_key_added` row of that operator, signed by the NEW key, that
// names the previous key; it may also carry an endorsement, the previous key's
// signature over the handoff (`handoffMessage`), which binds the new key to the
// chain position it starts at. Every verifier (chain-anchor.ts, bundle-verify.ts,
// tools/redlog-verify.py) starts each operator at its initial key and follows
// the chain's key-change rows; a row is checked against the key in force at its
// position. The periods a database (`operator_keys`) or a bundle
// (`operators.json` `signerKeys`) lists are a cache of what the chain says, and
// must equal it exactly, or the walk fails: a list that adds, moves or drops a
// period vouches for nothing.
//
// A period is half open: `validFrom` inclusive, `validUntil` exclusive, in ms
// of `created_at`; null is unbounded. The change row's `created_at` is where
// the new period starts. An operator with one key, which is every project and
// bundle from before this, has one period with both bounds null and no change
// row: every row is checked against that key, as before.

import crypto from 'crypto'
import { kindTagOf } from './kinds/tag'

export const KEY_CHANGE_SUBTYPE = 'signing_key_added'

export interface SignerKey {
  publicKey: string
  validFrom: number | null
  validUntil: number | null
}

/** One change the chain records. */
export interface KeyChange {
  operatorId: string
  eventId: string
  at: number
  fingerprint: string
  previousFingerprint: string | null
  reason: string
  /** Signed over the handoff by the previous key. */
  endorsed: boolean
}

/** SHA-256 of the raw key bytes, as the report prints it. */
export function keyFingerprint(publicKeyB64: string): string {
  return crypto.createHash('sha256').update(Buffer.from(publicKeyB64, 'base64')).digest('hex')
}

/** What the previous key signs to endorse its successor: the operator, both
 *  keys and the chain position the new key starts after. */
export function handoffMessage(operatorId: string, previousPublicKey: string, publicKey: string, prevHash: string | null): string {
  return `redlog-signing-key-handoff/1\n${operatorId}\n${previousPublicKey}\n${publicKey}\n${prevHash ?? ''}`
}

export function isKeyChangeRow(row: { agent_type?: unknown }, data: unknown): boolean {
  const { agent_type: agentType } = row
  return typeof agentType === 'string' && !!data && typeof data === 'object' && !Array.isArray(data)
    && kindTagOf(agentType, data as Record<string, unknown>) === `system:${KEY_CHANGE_SUBTYPE}`
}

// Strict, the same as tools/redlog-verify.py `_is_bound`: a JSON integer in
// the safe range. Python parses `1e3` and `1000.0` to floats and refuses them;
// JSON.parse makes both the number 1000, so the bundle reader also checks the
// text (`strictIntegerBounds`).
const bound = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isSafeInteger(v))

/** `operators.json`'s `signerKeys`, or a reason it is not one: non-empty, in
 *  chain order, contiguous (each period starts where the one before ends),
 *  the first unbounded before and the last unbounded after. The same rule as
 *  tools/redlog-verify.py `_parse_signer_keys`. */
export function parseSignerKeys(value: unknown): SignerKey[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) return { error: 'signerKeys must be a non-empty list' }
  const keys: SignerKey[] = []
  for (const k of value) {
    if (!k || typeof k !== 'object' || Array.isArray(k)) return { error: 'signerKeys entry is not an object' }
    const { publicKey, validFrom, validUntil } = k as Record<string, unknown>
    if (typeof publicKey !== 'string' || publicKey === '' || !bound(validFrom) || !bound(validUntil)) return { error: 'signerKeys entry is malformed' }
    if (validFrom !== null && validUntil !== null && validUntil <= validFrom) return { error: 'signerKeys period ends before it starts' }
    keys.push({ publicKey, validFrom, validUntil })
  }
  for (let i = 1; i < keys.length; i++) {
    if (keys[i - 1].validUntil === null || keys[i].validFrom !== keys[i - 1].validUntil) return { error: 'signerKeys periods overlap or leave a gap' }
  }
  if (keys[0].validFrom !== null) return { error: 'signerKeys first period has a start' }
  if (keys[keys.length - 1].validUntil !== null) return { error: 'signerKeys last period is not open' }
  return keys
}

/** True when the JSON text writes every validFrom/validUntil as a plain
 *  integer (no exponent, no fraction), which is what the Python verifier's
 *  parser keeps as an int. */
export function strictIntegerBounds(jsonText: string): boolean {
  return !/"valid(?:From|Until)"\s*:\s*-?\d+(?:\.\d+|[eE][-+]?\d+|\.\d+[eE][-+]?\d+)/.test(jsonText)
}

const samePeriods = (a: readonly SignerKey[], b: readonly SignerKey[]): boolean =>
  a.length === b.length && a.every((k, i) => k.publicKey === b[i].publicKey && k.validFrom === b[i].validFrom && k.validUntil === b[i].validUntil)

/**
 * Each operator's key along the chain. `initial` is the key each operator
 * starts with (the first period of the cache, or the one key of a single-key
 * cache). A walker asks `keyFor` for an ordinary row, and for a key-change row
 * calls `check` before verifying its signature with `data.publicKey`, then
 * `commit` once the signature and the endorsement are known.
 */
export class KeyLedger {
  private readonly current = new Map<string, string | null>()
  private readonly derived = new Map<string, SignerKey[]>()
  readonly changes: KeyChange[] = []

  constructor(initial: ReadonlyMap<string, string | null>) {
    for (const [op, key] of initial) {
      this.current.set(op, key)
      this.derived.set(op, key ? [{ publicKey: key, validFrom: null, validUntil: null }] : [])
    }
  }

  keyFor(operatorId: string): string | null {
    return this.current.get(operatorId) ?? null
  }

  /** Why a key-change row cannot be one, or null. */
  check(row: { operator_id?: unknown; signature?: unknown }, data: Record<string, unknown>): string | null {
    const op = row.operator_id
    if (typeof op !== 'string' || op === '') return 'key change names no operator'
    const { publicKey, previousPublicKey, fingerprint, reason, endorsement } = data
    if (typeof publicKey !== 'string' || publicKey === '') return 'key change carries no public key'
    if (fingerprint !== keyFingerprint(publicKey)) return 'key change fingerprint does not match its key'
    if (typeof reason !== 'string' || reason === '') return 'key change carries no reason'
    if (endorsement !== null && typeof endorsement !== 'string') return 'key change endorsement is malformed'
    const now = this.keyFor(op)
    if ((previousPublicKey ?? null) !== now) return 'key change does not follow the operator\'s current key'
    if (publicKey === now) return 'key change to the key already in use'
    if (endorsement !== null && now === null) return 'key change endorsed with no previous key'
    if (typeof row.signature !== 'string' || row.signature === '') return 'key change is not signed by its new key'
    return null
  }

  commit(row: { id?: unknown; operator_id?: unknown; created_at?: unknown }, data: Record<string, unknown>, endorsed: boolean): string | null {
    const op = row.operator_id as string
    const at = row.created_at
    if (typeof at !== 'number' || !Number.isSafeInteger(at)) return 'key change has no created_at to start its period'
    const publicKey = data.publicKey as string
    const list = this.derived.get(op) ?? []
    const last = list[list.length - 1]
    if (last) {
      if (last.validFrom !== null && at <= last.validFrom) return 'key change starts before the period it ends'
      last.validUntil = at
    }
    list.push({ publicKey, validFrom: at, validUntil: null })
    this.derived.set(op, list)
    const previous = this.current.get(op) ?? null
    this.current.set(op, publicKey)
    this.changes.push({
      operatorId: op, eventId: String(row.id), at, fingerprint: keyFingerprint(publicKey),
      previousFingerprint: previous === null ? null : keyFingerprint(previous), reason: String(data.reason), endorsed
    })
    return null
  }

  periods(operatorId: string): SignerKey[] {
    return this.derived.get(operatorId) ?? []
  }

  /** Why the cache is not what the chain says, or null. Every operator either
   *  side names is compared. */
  mismatch(cache: ReadonlyMap<string, readonly SignerKey[]>): string | null {
    for (const op of new Set([...cache.keys(), ...this.derived.keys()])) {
      if (!samePeriods(cache.get(op) ?? [], this.periods(op))) return `the signing keys listed for operator ${op} do not match the key changes on the chain`
    }
    return null
  }
}
