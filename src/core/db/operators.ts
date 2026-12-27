import crypto from 'crypto'
import { cleanOperatorName } from '../operator-identity'
import type Database from 'better-sqlite3'
import { ensureOperatorKeys, getDB } from './index'
import { generateOperatorKeyPair } from '../signing'
import type { SignerKey } from '../signer-keys'

export interface Operator {
  id: string
  name: string
  isPrimary: boolean
  createdAt: number
  revokedAt: number | null
  signerPubKey: string | null
}

interface OperatorRow {
  id: string
  name: string
  token_hash: string
  is_primary: number
  created_at: number
  revoked_at: number | null
  signer_pub_key: string | null
}

function rowToOperator(row: OperatorRow): Operator {
  return {
    id: row.id,
    name: row.name,
    isPrimary: !!row.is_primary,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? null,
    signerPubKey: row.signer_pub_key ?? null
  }
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function generateToken(): string {
  return crypto.randomBytes(32).toString('hex')
}

export function slugifyOperatorId(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'op'
  return `${base}-${Math.random().toString(36).slice(2, 8)}`
}

export function createOperator(opts: {
  id: string
  name: string
  token: string
  isPrimary?: boolean
}): Operator {
  const db = getDB()
  const now = Date.now()
  db.prepare(
    `INSERT INTO operators (id, name, token_hash, is_primary, created_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL)`
  ).run(opts.id, opts.name, hashToken(opts.token), opts.isPrimary ? 1 : 0, now)
  // v0.6.89: mint a signing keypair alongside the operator. Public key is
  // mirrored into the DB so verify never touches disk to walk history.
  // Failures (permissions, no home dir writable) degrade to an unsigned
  // operator — the audit chain hash still protects events, and
  // verifyChainFullAsync reports "unsigned" rather than "broken".
  let signerPubKey: string | null = null
  try {
    const kp = generateOperatorKeyPair(opts.id)
    signerPubKey = kp.publicKey
    db.prepare(`UPDATE operators SET signer_pub_key = ? WHERE id = ?`).run(signerPubKey, opts.id)
    db.prepare(`INSERT INTO operator_keys (operator_id, public_key, valid_from, valid_until, added_at, reason)
      SELECT ?, ?, NULL, NULL, ?, 'created' WHERE NOT EXISTS (SELECT 1 FROM operator_keys WHERE operator_id = ?)`)
      .run(opts.id, signerPubKey, now, opts.id)
  } catch { /* leave signer_pub_key NULL — operator remains functional, just unsigned */ }
  return {
    id: opts.id, name: opts.name, isPrimary: !!opts.isPrimary,
    createdAt: now, revokedAt: null, signerPubKey
  }
}

export function updateOperatorToken(id: string, token: string): boolean {
  const db = getDB()
  const info = db.prepare(
    `UPDATE operators SET token_hash = ?, revoked_at = NULL WHERE id = ?`
  ).run(hashToken(token), id)
  // v0.6.89: token rotation is NOT signing-key rotation. Token != identity —
  // it's the HTTP auth cookie for the local API server; the signing key is
  // the operator's cryptographic identity. Rotating the signing key would
  // invalidate every past-signed event for this operator (no way to re-sign
  // history without also re-hashing, which breaks the chain), so key rotation
  // needs its own IPC + a supersedes-relation design. Punted from v0.6.89.
  //
  return info.changes > 0
}

// v0.6.89: read the operator's public signing key without touching disk.
// verifyChainFullAsync calls this once per row (cheap — small operator set); the
// DB copy is authoritative for chain verification.
export function getOperatorSignerPubKey(id: string): string | null {
  const db = getDB()
  const row = db.prepare(`SELECT signer_pub_key FROM operators WHERE id = ?`).get(id) as { signer_pub_key: string | null } | undefined
  return row?.signer_pub_key ?? null
}

export function renameOperator(id: string, name: string): boolean {
  const db = getDB()
  const info = db.prepare(`UPDATE operators SET name = ? WHERE id = ?`).run(name, id)
  return info.changes > 0
}

export function revokeOperator(id: string): boolean {
  const db = getDB()
  const info = db.prepare(
    `UPDATE operators SET revoked_at = ? WHERE id = ? AND is_primary = 0`
  ).run(Date.now(), id)
  return info.changes > 0
}

export function deleteOperator(id: string): boolean {
  const db = getDB()
  const info = db.prepare(`DELETE FROM operators WHERE id = ? AND is_primary = 0`).run(id)
  return info.changes > 0
}

export function listOperators(): Operator[] {
  const db = getDB()
  const rows = db.prepare(
    `SELECT id, name, token_hash, is_primary, created_at, revoked_at, signer_pub_key
     FROM operators ORDER BY is_primary DESC, created_at ASC`
  ).all() as OperatorRow[]
  return rows.map(rowToOperator)
}

export function resolveOperatorByToken(token: string): Operator | null {
  if (!token) return null
  const db = getDB()
  const row = db.prepare(
    `SELECT id, name, token_hash, is_primary, created_at, revoked_at, signer_pub_key
     FROM operators WHERE token_hash = ? AND revoked_at IS NULL`
  ).get(hashToken(token)) as OperatorRow | undefined
  return row ? rowToOperator(row) : null
}

export function getPrimaryOperator(): Operator | null {
  const db = getDB()
  const row = db.prepare(
    `SELECT id, name, token_hash, is_primary, created_at, revoked_at, signer_pub_key
     FROM operators WHERE is_primary = 1 LIMIT 1`
  ).get() as OperatorRow | undefined
  return row ? rowToOperator(row) : null
}

export function getPrimaryOperatorTokenHash(): string | null {
  const db = getDB()
  const row = db.prepare(
    `SELECT token_hash FROM operators WHERE is_primary = 1 LIMIT 1`
  ).get() as { token_hash: string } | undefined
  return row?.token_hash ?? null
}

/** Make `id` the primary operator: the one the project token resolves to.
 *
 *  An operator id is a signer. Events name the operator that wrote them and
 *  verification finds the public key by that id, so a row is never renamed
 *  to another id: that left every event signed before the change naming an
 *  operator that no longer existed. A different id gets its own row (or its
 *  old row back), and the previous primary stays on record, revoked, with
 *  the key that verifies what it signed. Throws when `id` is another live
 *  operator on the project: taking over someone else's identity is not a
 *  rename. */
export function ensurePrimaryOperator(id: string, rawName: string, token: string): Operator {
  // The name reaches the operators table and the bundle's signedBy. A config
  // the page did not write (edited by hand, restored) is cleaned here rather
  // than refused: refusing would stop the project from opening.
  const name = cleanOperatorName(rawName)
  if (name !== rawName) console.warn('[operators] the operator name held control, text-direction or zero-width characters, or was too long; they were removed for the operators table')
  const db = getDB()
  const existing = getPrimaryOperator()
  if (!existing) return createOperator({ id, name, token, isPrimary: true })
  if (existing.id === id) {
    if (existing.name !== name) renameOperator(id, name)
  } else {
    const other = db.prepare(`SELECT revoked_at FROM operators WHERE id = ?`).get(id) as { revoked_at: number | null } | undefined
    if (other && other.revoked_at === null) throw new Error(`operator id ${id} belongs to another operator on this project`)
    let created: Operator | null = null
    db.transaction(() => {
      // The token hash is unique, and the token is the project's: it moves.
      db.prepare(`UPDATE operators SET is_primary = 0, token_hash = ?, revoked_at = ? WHERE id = ?`)
        .run(hashToken(generateToken()), Date.now(), existing.id)
      if (other) db.prepare(`UPDATE operators SET is_primary = 1, name = ? WHERE id = ?`).run(name, id)
      else created = createOperator({ id, name, token, isPrimary: true })
    })()
    if (created) return created
  }
  updateOperatorToken(id, token) // also backfills signer_pub_key if missing
  // Re-read: updateOperatorToken may have minted a signing key just now.
  return getPrimaryOperator() ?? { ...existing, id, name }
}

/** Spec 073 FR-039: every key `id` signed with, oldest first. Empty for an
 *  operator with no key, or a database opened read-only from before the table
 *  existed; the caller then uses `signer_pub_key` for every row. */
export function operatorKeyHistory(id: string, database: Database.Database = getDB()): SignerKey[] {
  const exists = database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'operator_keys'`).get()
  if (!exists) return []
  return (database.prepare(`SELECT public_key, valid_from, valid_until FROM operator_keys WHERE operator_id = ?
    ORDER BY valid_from IS NOT NULL, valid_from, rowid`).all(id) as Array<{ public_key: string; valid_from: number | null; valid_until: number | null }>)
    .map((r) => ({ publicKey: r.public_key, validFrom: r.valid_from, validUntil: r.valid_until }))
}

/** Spec 073 FR-039: the periods the database lists for `id`, as both the
 *  chain walk and the bundle export read them: the open period's key is
 *  `signer_pub_key`, the copy every earlier version read; with no history, the
 *  one key covers every row. A walk compares these with the chain's key
 *  changes, and an export writes them, so the two never disagree. */
export function operatorSignerPeriods(id: string, database: Database.Database = getDB()): SignerKey[] {
  const row = database.prepare(`SELECT signer_pub_key FROM operators WHERE id = ?`).get(id) as { signer_pub_key: string | null } | undefined
  const current = row?.signer_pub_key || null
  const keys = operatorKeyHistory(id, database)
    .map((k) => k.validUntil === null ? { ...k, publicKey: current ?? '' } : k)
    .filter((k) => k.publicKey !== '')
  if (keys.length === 0 && current) return [{ publicKey: current, validFrom: null, validUntil: null }]
  return keys
}

/** Spec 073 FR-039: record in the cache the period a chained key-change row
 *  just started: the open period ends at `validFrom`, the change row's
 *  created_at, and `publicKey`'s starts there. Called only by
 *  signing-key-change.ts after it wrote that row; the walk fails if the two
 *  ever disagree. A key the operator had before gets a new period. */
export function addOperatorKey(
  operatorId: string, publicKey: string, validFrom: number, reason: string, now: number, database: Database.Database = getDB()
): void {
  ensureOperatorKeys(database)
  database.transaction(() => {
    const op = database.prepare(`SELECT signer_pub_key FROM operators WHERE id = ?`).get(operatorId) as { signer_pub_key: string | null } | undefined
    if (!op) throw new Error(`no operator ${operatorId}`)
    if (op.signer_pub_key === publicKey) throw new Error(`operator ${operatorId} already signs with this key`)
    const open = database.prepare(`SELECT valid_from FROM operator_keys WHERE operator_id = ? AND valid_until IS NULL`).get(operatorId) as { valid_from: number | null } | undefined
    if (open && open.valid_from !== null && validFrom <= open.valid_from) {
      throw new Error(`operator ${operatorId}: a new key period must start after the current one (${open.valid_from}); ${validFrom} does not`)
    }
    database.prepare(`UPDATE operator_keys SET valid_until = ? WHERE operator_id = ? AND valid_until IS NULL`).run(validFrom, operatorId)
    database.prepare(`INSERT INTO operator_keys (operator_id, public_key, valid_from, valid_until, added_at, reason) VALUES (?, ?, ?, NULL, ?, ?)`)
      .run(operatorId, publicKey, validFrom, now, reason)
    database.prepare(`UPDATE operators SET signer_pub_key = ? WHERE id = ?`).run(publicKey, operatorId)
  })()
}
