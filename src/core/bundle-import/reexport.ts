// C3.2(a) PR B2d-1: re-export an imported bundle view as a new v5 bundle.
//
// The view's verified copy of the bundle (`<view>/bundle/`) is read again
// through the verifier, and nothing of the view is written. The new bundle
// carries the source's delivered chain as it was, every position in order:
//   - a delivered row leaves as the source wrote it, unless the current mask
//     replaces something in it; then its `data` changes and the redaction
//     row declares the field, as every v5 bundle does;
//   - a stub (a row the source exporter withheld) leaves as it was;
//   - the source's own export rows after its boundary (its transcript
//     approval, its redaction row and its seal) are left out: both verifiers
//     read those only as the last lines of a bundle. What they said is in the
//     provenance row instead.
// Then three rows of the re-export's own, chained from the source's head in
// memory: `system:bundle_reexported` (the provenance: the verdict the import
// reached, the source's key fingerprints, its manifest and its seal), the
// redaction row and the seal.
//
// A source with any redacted row is refused (`source-redacted`). Such a row's
// hash and signature cover bytes the source did not deliver, so only the
// source's redaction row vouches for what was delivered, under the source's
// key. Re-declared in this export's redaction row it would be vouched for by
// the re-exporter's key alone: a source could plant a row naming any operator
// and have it read as verified. Carrying the source's redaction row as a
// segment the verifiers check against the source key is B2d-4.
//
// The new rows are signed by the operator given (`signer`), never by a key of
// the bundle's. A source that is not signed throughout is re-exported unsigned
// (no signature is added), so the re-export never reads better than its
// source: a chain mixing signed and unsigned rows fails authentication.
//
// Attachments (bodies, screenshots, casts, artifacts) are copied as the
// import verified them, not masked again (B2d-3); the manifest lists them in
// `unredactable`. The verifier and its wrappers are this app's, never the
// source's. Raw AI transcripts and their approval are not carried.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { verifyBundleDir, type VerifiedLine } from '../bundle-verify'
import { writeVerifierFiles, redactionEntries, type ManifestFile } from '../bundle-export'
import { REDACTION_SUBTYPE, SEAL_SUBTYPE, SEAL_VERSION, chainedRowCanonical, sealedManifestDigest, sha256Hex, type RedactionEntry } from '../evidence-rules'
import { canonicalStringify } from '../db/event-write'
import { deliveryRedactionPolicy, redactForDelivery } from '../delivery/redact'
import { isKeyChangeRow } from '../signer-keys'
import { readOperatorPublicKey, signEvent } from '../signing'
import { mkdirPrivate, restrictTree } from '../private-fs'
import { VIEW_COMPLETE } from './import'
import { readViewSummary } from './view-summary'
import { relativePathProblem } from './names'
import { inexactPaths } from './build'
import { bundleText } from './sanitize'
import { IMPORT_LIMITS } from './limits'
import { lootValuesAt } from '../delivery/loot-values'
import { takeExportSnapshot } from '../export-plan'

export const REEXPORT_SUBTYPE = 'bundle_reexported'
export const REEXPORT_VERSION = 1
const UNATTRIBUTED = 'unattributed-export'
/** What a re-export says about itself, in its provenance row. */
export const REEXPORT_NOTE = 'Re-exported from an imported bundle. Every row before this one is the source\'s, with the source\'s hash and signature, or unsigned where the source was. A row the redaction row names was verified at import and leaves changed only by this re-export\'s mask, which the redaction row declares. This row, the redaction row and the seal are the re-exporter\'s. The source\'s logged rows are not carried: events_logged.jsonl is empty, and source.logged records the source\'s logged count and digest. The stubs and the delivery record are the source\'s claims, carried as the source sealed them (source.seal names that seal); the re-exporter\'s key does not attest them.'

/** The files a re-export writes itself, never copied from the source. */
const REWRITTEN: readonly string[] = Object.freeze(['events.jsonl', 'events_logged.jsonl', 'operators.json', 'redlog-verify.py', 'verify.sh', 'verify.cmd',
  'README.md', 'manifest.json', 'manifest.sha256', 'manifest.hmac'])

export type ReexportRefusal = 'output-not-a-folder' | 'output-forbidden' | 'view-unreadable' | 'view-changed' | 'signer-conflict' | 'signing-failed' | 'source-redacted' | 'source-inexact'
export class ReexportRefused extends Error {
  constructor(readonly code: ReexportRefusal) { super(code) }
}

export interface ReexportOptions {
  /** The view's folder: `<views>/<id>`. Read only. */
  viewDir: string
  /** The folder the operator picked. The bundle is made inside it. */
  outRoot: string
  /** Folders the output may not be in or under (userData, the projects root). */
  forbidden: readonly string[]
  /** The operator whose key signs the new rows, or null for none. */
  signer: { operatorId: string; operatorName: string } | null
  /** The current mask words and plugin literals (the denylist). */
  denylist: readonly string[]
  /** The loot values of the view's own rows (viewLootValues, over the view's
   *  read-only database), masked as a live export masks them. */
  lootValues: readonly string[]
  /** This app's verifier (findBundleVerifier). */
  verifierPath: string
  /** Checked between lines; throws to stop (Cancel). */
  checkCancelled?: () => void
}

export interface ReexportResult {
  outDir: string
  exportId: string
  /** Delivered rows whose value this re-export's mask changed. */
  remasked: number
  /** Rows in the redaction row: the source's and this re-export's. */
  redactedRows: number
  signed: boolean
}

type Row = Record<string, unknown>

const real = (p: string): string | null => { try { return fs.realpathSync(p) } catch { return null } }
const within = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** The output folder, checked: an existing directory, not in or under a
 *  forbidden folder or the view, by real path. */
export function checkOutputRoot(outRoot: string, viewDir: string, forbidden: readonly string[]): string {
  const out = real(outRoot)
  if (!out || !fs.statSync(out).isDirectory()) throw new ReexportRefused('output-not-a-folder')
  for (const f of [viewDir, ...forbidden]) {
    const r = real(f)
    if (r && within(out, r)) throw new ReexportRefused('output-forbidden')
  }
  return out
}

export function reexportView(opts: ReexportOptions): ReexportResult {
  const outRoot = checkOutputRoot(opts.outRoot, opts.viewDir, opts.forbidden)
  const source = path.join(opts.viewDir, 'bundle')
  const summary = readViewSummary(opts.viewDir, VIEW_COMPLETE)
  if (!summary) throw new ReexportRefused('view-unreadable')
  const cancelled = opts.checkCancelled ?? (() => {})

  // The source, read again: what the import verified must still verify the same.
  const lines: VerifiedLine[] = []
  const verdict = verifyBundleDir(source, { onLine: (l) => { lines.push(l) } })
  if (verdict.category !== summary.category) throw new ReexportRefused('view-changed')
  let manifestBytes: Buffer, sourceManifest: Row, sourceOperators: Row[]
  try {
    manifestBytes = fs.readFileSync(path.join(source, 'manifest.json'))
    sourceManifest = JSON.parse(manifestBytes.toString('utf8')) as Row
    sourceOperators = JSON.parse(fs.readFileSync(path.join(source, 'operators.json'), 'utf8')) as Row[]
    if (!Array.isArray(sourceOperators)) throw new Error('operators')
  } catch { throw new ReexportRefused('view-unreadable') }
  const sourceTiers = isObj(sourceManifest.tiers) ? sourceManifest.tiers : {}
  const sourceLogged = {
    count: lines.filter((l) => l.file === 'events_logged.jsonl').length,
    digest: isObj(sourceTiers.loggedDigest) ? sourceTiers.loggedDigest : null,
  }

  // Who signs. Only a source signed throughout is signed again.
  const signedSource = summary.category === 'verified' || summary.category === 'keyChangeUnendorsed'
  const signerKey = opts.signer && signedSource ? readOperatorPublicKey(opts.signer.operatorId) : null
  const signer = signerKey && opts.signer ? opts.signer : null
  const signerId = signer?.operatorId ?? UNATTRIBUTED
  // The signer is added to operators.json only when the source does not list
  // it; listed, it must be the same single key, with no other key history.
  const known = sourceOperators.find((o) => o && o.id === signerId)
  if (known) {
    const keys = known.signerKeys
    const sameHistory = keys === undefined || (Array.isArray(keys) && keys.length === 1 && isObj(keys[0])
      && keys[0].publicKey === signerKey && keys[0].validFrom === null && keys[0].validUntil === null)
    if (!signer || known.signerPubKey !== signerKey || !sameHistory) throw new ReexportRefused('signer-conflict')
  }

  // The source's own export rows, and its declared replacements.
  let sourceSeal: { exportId: unknown; rowId: unknown; rowHash: unknown; lineSha256: string; manifestSha256: unknown } | null = null
  /** The source seal's delivery record (FR-113): what it withheld, which the
   *  stubs carried over still are. */
  let sourceDelivery: Row | null = null
  let sourceApproval = false
  for (const l of lines) {
    const data = typeof l.row.data === 'string' ? JSON.parse(l.row.data) as Row : null
    if (l.kind === 'redacted') throw new ReexportRefused('source-redacted')
    if (l.kind === 'seal' && data) {
      sourceSeal = { exportId: data.exportId ?? null, rowId: l.row.id ?? null, rowHash: l.row.hash ?? null, lineSha256: sha256Hex(l.text), manifestSha256: data.manifestSha256 ?? null }
      sourceDelivery = data.delivery && typeof data.delivery === 'object' && !Array.isArray(data.delivery) ? data.delivery as Row : null
    }
    if (l.kind === 'approval') sourceApproval = true
  }

  const policy = deliveryRedactionPolicy({ denylist: [...opts.denylist], lootValues: [...opts.lootValues] })
  const exportId = crypto.randomUUID()
  const redactions: RedactionEntry[] = []
  let remasked = 0
  const redactedIds = new Set<string>()

  /** The row as it leaves, and its entries in the redaction row. Every row
   *  here was verified at import against its own hash (no source row is
   *  redacted: refused above). */
  const deliver = (l: VerifiedLine): string => {
    const row = l.row
    const id = String(row.id)
    const stored = typeof row.data === 'string' ? JSON.parse(row.data) as Row : null
    if (!stored || isKeyChangeRow(row, stored)) return l.text
    const out = redactForDelivery({ agentType: String(row.agent_type ?? 'unknown'), data: stored }, policy)
    const masked: Row = { ...out.data }
    delete masked.redactions
    if (canonicalStringify(masked) === canonicalStringify(stored)) return l.text
    const entries = redactionEntries(id, stored, masked)
    if (!entries.length) return l.text
    // A value JS cannot hold exactly (an integer beyond 2^53, a lone
    // surrogate) is not re-serialized: refused, until a stub reason for it
    // exists in both verifiers (B2d-4).
    if (inexactPaths(stored).length) throw new ReexportRefused('source-inexact')
    remasked++
    redactions.push(...entries)
    redactedIds.add(id)
    return JSON.stringify({ ...row, data: JSON.stringify(masked) })
  }

  // The final name is taken first, exclusively (no recursive mkdir), so two
  // exports and anything else in the folder cannot share it.
  const finalDir = (() => {
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const base = path.join(outRoot, `bundle-reexport-${ts}`)
    for (let n = 1; n < 1000; n++) {
      const dir = n === 1 ? base : `${base}-${n}`
      try { fs.mkdirSync(dir, { mode: 0o700 }); return dir } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
    }
    throw new ReexportRefused('output-not-a-folder')
  })()
  const work = `${finalDir}.partial-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  try {
    mkdirPrivate(work)
    // events.jsonl: the source's positions, then the provenance row.
    const eventsHash = crypto.createHash('sha256')
    let eventsBytes = 0
    const eventsFd = fs.openSync(path.join(work, 'events.jsonl'), 'wx', 0o600)
    const writeLine = (text: string): void => {
      const b = Buffer.from(text + '\n')
      fs.writeSync(eventsFd, b)
      eventsHash.update(b)
      eventsBytes += b.length
    }
    let count = 0
    let lastHash: string | null = null
    let firstChained: Row | null = null
    for (const l of lines) {
      if (l.file !== 'events.jsonl') continue
      cancelled()
      if (l.kind === 'redacted' || l.kind === 'seal' || l.kind === 'approval') continue
      writeLine(l.kind === 'stub' ? l.text : deliver(l))
      firstChained ??= l.row
      lastHash = (l.row.hash as string | null) ?? null
      count++
    }
    const engagementId = String(sourceManifest.engagementId ?? firstChained?.engagement_id ?? '')
    const now = Date.now()
    /** A new chained row of this re-export's, linked to `prev` and signed. */
    const newRow = (data: Row, prev: string | null): Row => {
      const row: Row = {
        id: crypto.randomUUID(), timestamp: now, engagement_id: engagementId, session_id: `reexport-${exportId}`, operator_id: signerId,
        agent_type: 'system', hostname: os.hostname(), source_ip: null, target_id: null, data: JSON.stringify(data),
        hash: null, prev_hash: prev, created_at: now, monotonic_ns: null, ntp_offset_ms: null, signature: null,
      }
      const canonical = chainedRowCanonical(row as Parameters<typeof chainedRowCanonical>[0], data)
      row.hash = sha256Hex(canonical)
      row.signature = signer ? signEvent(canonical, signer.operatorId) : null
      // One unsigned row among signed ones fails authentication: stop instead.
      if (signer && !row.signature) throw new ReexportRefused('signing-failed')
      return row
    }
    const provenance = newRow({
      subtype: REEXPORT_SUBTYPE,
      reexportVersion: REEXPORT_VERSION,
      exportId,
      source: {
        category: summary.category,
        verifiedAt: summary.completedAt,
        signers: summary.signers.map((s) => ({ fingerprint: s.fingerprint, operatorId: s.operatorId })),
        keyChanges: summary.keyChanges.map((c) => ({ operatorId: c.operatorId, previous: c.previous, next: c.next, endorsed: c.endorsed })),
        manifestSha256: sha256Hex(manifestBytes),
        chainHead: sourceManifest.chainHead ?? null,
        seal: sourceSeal,
        transcriptsLeftOut: sourceApproval,
        stubs: summary.stubs,
        inexact: summary.inexact,
        logged: { count: sourceLogged.count, loggedDigest: sourceLogged.digest, carried: false },
      },
      policyVersion: policy.policyVersion,
      description: REEXPORT_NOTE,
    }, lastHash)
    writeLine(JSON.stringify(provenance))
    count++
    const headHash = provenance.hash as string

    // events_logged.jsonl: required, and empty. A logged row is vouched for
    // only by the seal's loggedDigest, and a local seal would vouch for the
    // source's rows (a row claiming a local operator among them): left out,
    // counted in the provenance row (B2d-4 carries them in the source's segment).
    fs.writeFileSync(path.join(work, 'events_logged.jsonl'), '', { mode: 0o600, flag: 'wx' })

    // Every other file the source listed, as the import verified it, except
    // its transcripts, its verifier and its wrappers, and the files rewritten here.
    const files: ManifestFile[] = []
    const transcripts = new Set(((sourceManifest.rawAgentTranscripts as { files?: Array<{ path?: unknown }> } | undefined)?.files ?? []).map((f) => String(f.path)))
    for (const f of (sourceManifest.files as ManifestFile[] | undefined) ?? []) {
      if (typeof f.path !== 'string') throw new ReexportRefused('view-unreadable')
      const named = rewrittenNameProblem(f.path)
      if (named === 'rewritten') continue // the source's own copy of a file written here
      if (named === 'case') throw new ReexportRefused('view-unreadable')
      if (transcripts.has(f.path)) continue
      cancelled()
      // The import checked every name; checked again before a path is made of it.
      if (typeof f.path !== 'string' || relativePathProblem(f.path, IMPORT_LIMITS.depth)) throw new ReexportRefused('view-unreadable')
      const from = path.join(source, f.path)
      const to = path.join(work, f.path)
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
      files.push({ path: f.path, bytes: f.bytes, sha256: f.sha256 })
    }
    const operators = signer && !known ? [...sourceOperators, { id: signer.operatorId, name: signer.operatorName, isPrimary: false, createdAt: now, revokedAt: null, signerPubKey: signerKey }] : sourceOperators
    fs.writeFileSync(path.join(work, 'operators.json'), JSON.stringify(operators, null, 2), { mode: 0o600 })
    files.push(fileEntry(work, 'operators.json'))
    files.push(fileEntry(work, 'events_logged.jsonl'))
    files.push(...writeVerifierFiles(work, opts.verifierPath))
    fs.writeFileSync(path.join(work, 'README.md'), README, { mode: 0o600 })
    files.push(fileEntry(work, 'README.md'))

    // The redaction row, when anything is declared, then the manifest and the seal.
    const redactedRows = redactedIds.size
    if (redactions.length) {
      writeLine(JSON.stringify(newRow({
        subtype: REDACTION_SUBTYPE, exportId, policyVersion: policy.policyVersion, replacements: redactions,
        description: `re-export redacted: ${redactedRows} delivered row(s), ${redactions.length} field(s)`,
      }, headHash)))
    }
    const unredactable = files.map((f) => f.path).filter((p) => /^(screenshots|casts|artifacts|http-bodies)\//.test(p)).sort()
    const manifest: Row = {
      evidence: { kind: 'complete-chain', selection: (sourceManifest.evidence as Row | undefined)?.selection ?? 'all', sourceChain: (sourceManifest.evidence as Row | undefined)?.sourceChain ?? null },
      bundleVersion: 5,
      createdAt: new Date(now).toISOString(),
      hostname: os.hostname(),
      engagementId,
      signedBy: null,
      chainHead: { hash: sha256Hex(headHash + String(count)), eventCount: count },
      lastAnchor: sourceManifest.lastAnchor ?? null,
      withheld: sourceManifest.withheld,
      includedOutOfScope: sourceManifest.includedOutOfScope ?? 0,
      redacted: { rows: redactedRows },
      unredactable,
      tiers: {
        chained: count + 1 + (redactions.length ? 1 : 0),
        logged: 0,
      },
      ...(sourceManifest.attachments ? { attachments: sourceManifest.attachments } : {}),
      ...(sourceManifest.attachmentScopePolicy ? { attachmentScopePolicy: sourceManifest.attachmentScopePolicy } : {}),
      files,
      seal: { exportId },
      omittedAttachments: sourceManifest.omittedAttachments ?? [],
    }
    // The source's delivery record, as this export's: the same stubs and
    // counts, named for this export and this time. Its basis stays the
    // source's (the provenance row says whose).
    const delivery = sourceDelivery ? { ...JSON.parse(JSON.stringify(sourceDelivery)) as Row, exportId, at: new Date(now).toISOString(), destination: 'folder' } : null
    const seal = newRow({
      subtype: SEAL_SUBTYPE, sealVersion: SEAL_VERSION, exportId, ...(delivery ? { delivery } : {}), bundleVersion: 5,
      manifestSha256: sealedManifestDigest(manifest),
      events: { count, bytes: eventsBytes, sha256: eventsHash.copy().digest('hex'), headHash },
      description: `re-export sealed: ${count} chained row(s), ${files.length} file(s)`,
    }, headHash)
    writeLine(JSON.stringify(seal))
    fs.closeSync(eventsFd)
    files.unshift({ path: 'events.jsonl', bytes: eventsBytes, sha256: eventsHash.digest('hex') })
    const bytes = Buffer.from(JSON.stringify(manifest, null, 2))
    fs.writeFileSync(path.join(work, 'manifest.json'), bytes, { mode: 0o600 })
    fs.writeFileSync(path.join(work, 'manifest.sha256'), sha256Hex(bytes) + '\n', { mode: 0o600 })

    const self = verifyBundleDir(work, { hashOnly: true, selfCheck: true })
    if (self.category === 'malformed' || self.category === 'sealMismatch' || self.category === 'failed') {
      throw new Error(`re-export failed its own verification: ${self.problems.slice(0, 3).map((p) => bundleText(p)).join('; ')}`)
    }
    restrictTree(work)
    // Into the name taken above, still empty: rename(2) replaces an empty
    // directory; where it does not (Windows), it is removed first.
    try { fs.renameSync(work, finalDir) } catch {
      fs.rmdirSync(finalDir)
      fs.renameSync(work, finalDir)
    }
    return { outDir: finalDir, exportId, remasked, redactedRows, signed: !!signer }
  } catch (e) {
    fs.rmSync(work, { recursive: true, force: true })
    try { fs.rmdirSync(finalDir) } catch { /* not empty or gone: left */ }
    throw e
  }
}

function fileEntry(dir: string, rel: string): ManifestFile {
  const b = fs.readFileSync(path.join(dir, rel))
  return { path: rel, bytes: b.length, sha256: sha256Hex(b) }
}

const README = [
  '# RedLog evidence bundle (re-exported)',
  '',
  'This bundle was re-exported from a bundle imported into RedLog as a read-only view.',
  'Its rows are the source bundle\'s, signed by the source\'s keys. The last rows of',
  'events.jsonl are the re-exporter\'s: a `system:bundle_reexported` row that records the',
  'source\'s verdict, key fingerprints, manifest, seal and redaction policy, the redaction',
  'row and the seal. The redaction row declares the source\'s replacements together with',
  'the re-exporter\'s, under the re-exporter\'s signature.',
  '',
  'Attachments are copied as imported: mask rules added since the import apply to rows,',
  'not to attachments.',
  '',
  'The source\'s logged rows (events_logged.jsonl) are not carried: the file is empty,',
  'and the provenance row records the source\'s logged count and digest.',
  '',
  'Run `bash verify.sh` (or `verify.cmd` on Windows) to check it.',
  '',
].join('\n')

/** A source file's name against the files a re-export writes: `rewritten`
 *  for one of them (left out), `case` for one of them in another case
 *  (refused: on a case-insensitive disk `Verify.sh` is `verify.sh`), null for
 *  any other. */
export function rewrittenNameProblem(rel: string): 'rewritten' | 'case' | null {
  if (REWRITTEN.includes(rel)) return 'rewritten'
  const lower = rel.toLowerCase()
  return REWRITTEN.some((f) => f.toLowerCase() === lower) ? 'case' : null
}

const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)

/** The loot values of the open view's own rows, as a live export reads them
 *  (lootValuesAt over a snapshot of the read-only database). The view's
 *  database must be the one open (openReadonlyProjectDB). */
export function viewLootValues(): string[] {
  return lootValuesAt(takeExportSnapshot()).values
}
