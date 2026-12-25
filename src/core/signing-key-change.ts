// Spec 073 FR-039 (owner, 2026-12-25): writing a signing-key change.
//
// A change is a chained `system:signing_key_added` row of the operator, signed
// by the NEW key (the one this computer holds, which the write signs with),
// naming the previous key and, when the previous key's holder can sign, its
// endorsement over the handoff. Only after that row is written does the cache
// (`operator_keys`, `operators.signer_pub_key`) follow it; verifiers read the
// row, not the cache (signer-keys.ts).
//
// A restore on another computer only chooses the key (project-backup.ts); the
// row is written here on the project's first open, through the one database
// the app opens (startProject), before any other row. Writing it into the
// copy during the restore would have opened a second project database while
// capture could still arrive.

import fs from 'fs'
import path from 'path'
import { dbReadOnly, getDB } from './db/index'
import { ingestEvent } from './ingest'
import { addOperatorKey, getOperatorSignerPubKey } from './db/operators'
import { writePrivateFileAtomic } from './private-fs'
import { readOperatorPublicKey, signEvent } from './signing'
import { RESTORED_FROM, type SigningKeyChange } from './project-backup'
import { handoffMessage, keyFingerprint, KEY_CHANGE_SUBTYPE } from './signer-keys'
import { keyChangeRefusalMessage } from './key-change-refused'

export interface RecordedKeyChange {
  eventId: string
  at: number
  publicKey: string
  fingerprint: string
  previousFingerprint: string | null
  endorsed: boolean
}

/** On the open database: `publicKey` (this computer's key for `operatorId`)
 *  signs that operator's rows from this row on. `endorse`, when given, signs
 *  the handoff with the previous key; null leaves the change unendorsed,
 *  which every verifier reports as such. Null when `publicKey` is already the
 *  operator's key. */
export function recordSigningKeyChange(opts: {
  operatorId: string
  engagementId: string
  publicKey: string
  reason: string
  endorse?: (message: string, previousPublicKey: string) => string | null
}): RecordedKeyChange | null {
  const previous = getOperatorSignerPubKey(opts.operatorId)
  if (previous === opts.publicKey) return null
  // Nothing is written unless this computer can sign it with that key: an
  // unsigned change row would stay on the chain and fail every verifier.
  if (readOperatorPublicKey(opts.operatorId) !== opts.publicKey || signEvent('', opts.operatorId) === null) {
    throw new Error(`this computer cannot sign with the new key for operator ${opts.operatorId}`)
  }
  // The row this one will link to: the endorsement binds the new key to it.
  const prevHash = (getDB().prepare(`SELECT hash FROM events WHERE hash IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`).get() as { hash: string } | undefined)?.hash ?? null
  const endorsement = previous && opts.endorse ? opts.endorse(handoffMessage(opts.operatorId, previous, opts.publicKey, prevHash), previous) : null
  const event = ingestEvent('system', {
    subtype: KEY_CHANGE_SUBTYPE,
    publicKey: opts.publicKey,
    previousPublicKey: previous,
    fingerprint: keyFingerprint(opts.publicKey),
    reason: opts.reason,
    endorsement
  }, { operatorId: opts.operatorId, engagementId: opts.engagementId })
  if (!event) throw new Error('the key-change row was not written')
  if (!event.signature) throw new Error('the key-change row is not signed: this computer has no key for the operator')
  if (endorsement && event.prevHash !== prevHash) throw new Error('the chain moved while the key change was endorsed')
  addOperatorKey(opts.operatorId, opts.publicKey, event.createdAt, opts.reason, Date.now(), getDB())
  return {
    eventId: event.id, at: event.createdAt, publicKey: opts.publicKey, fingerprint: keyFingerprint(opts.publicKey),
    previousFingerprint: previous ? keyFingerprint(previous) : null, endorsed: endorsement !== null
  }
}

/** Spec 073 FR-039: on the first open of a project restored on another
 *  computer, before any other row is written, the chained change the restore
 *  left pending (restored-from.json `signingKey`). Called by startProject once
 *  the database is open and bound. Writes nothing when there is no pending
 *  change or the project is read-only (a read-only session signs nothing).
 *
 *  Throws, with a `keyChangeRefusalMessage`, when the change is pending and
 *  its row is not written: this computer's key is not the one the restore
 *  chose (the folder moved on again), or the write failed. startProject then
 *  refuses the open, so this computer never signs a row before the change
 *  that names its key; such rows would leave the chain unverifiable from
 *  there. The record gets the change row's id and time. */
export function applyRestoredKeyChange(projectDir: string, engagementId: string, localPublicKey: (operatorId: string) => string | null): RecordedKeyChange | null {
  const file = path.join(projectDir, RESTORED_FROM)
  if (!fs.existsSync(file)) return null
  const record = JSON.parse(fs.readFileSync(file, 'utf8')) as { signingKey?: SigningKeyChange } & Record<string, unknown>
  const pending = record.signingKey
  if (!pending || pending.kind !== 'added' || pending.eventId !== undefined || dbReadOnly()) return null
  const local = localPublicKey(pending.operatorId)
  if (local !== pending.publicKey) {
    const has = local === null ? 'no key' : `sha256:${keyFingerprint(local)}`
    throw new Error(keyChangeRefusalMessage('key-mismatch', `the restore chose sha256:${pending.fingerprint} for operator ${pending.operatorId}; this computer holds ${has}`))
  }
  let recorded: RecordedKeyChange | null
  try {
    recorded = recordSigningKeyChange({ operatorId: pending.operatorId, engagementId, publicKey: pending.publicKey, reason: 'restore-other-computer' })
  } catch (error) {
    throw new Error(keyChangeRefusalMessage('not-written', error instanceof Error ? error.message : String(error)))
  }
  // The row is written; a record left without its id only means the next open
  // finds the key already the operator's and writes the record again.
  try {
    writePrivateFileAtomic(file, JSON.stringify({ ...record, signingKey: { ...pending, eventId: recorded?.eventId ?? null, at: recorded?.at ?? null } }, null, 2) + '\n')
  } catch (error) {
    console.error('[project] the signing-key change was written; recording it in restored-from.json failed:', error)
  }
  return recorded
}
