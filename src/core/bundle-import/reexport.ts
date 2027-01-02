// C3.2(a) PR B2d-1, B2d-4: re-export an imported bundle view as a new bundle
// that carries the source's export as a source section (bundle v6, the
// owner's choice A, 2026-12-30; specs/077-personal-content-and-delivery/
// reexport-nested-source.md).
//
// The view's verified copy of the bundle (`<view>/bundle/`) is read again
// through the verifier, and nothing of the view is written. The new bundle's
// events.jsonl starts with the source's events.jsonl, every line in order:
// its chain positions (rows and stubs), then its own export rows after its
// boundary (its transcript approval, its redaction row and its seal). The
// manifest declares that section (`source.lines`), and source/manifest.json is
// the source's manifest byte for byte, so both verifiers check the section
// with the source's key: the stubs, the withheld counts, the redacted rows and
// the logged rows are vouched for by the source's seal, never by the
// re-exporter's.
//
// The current mask (the shared delivery mask, as a live export uses it) is
// run over every row:
//   - a source with a redaction row leaves exactly as sealed. If the mask
//     would change any row, chained or logged, the re-export is refused
//     (`source-sealed-masked`): a change there could only be vouched for by
//     the re-exporter's key;
//   - a source without one has every chained row hash-checked and signed, so a
//     row the mask changes leaves changed, and this export's redaction row
//     declares it. The verifiers then say the source's seal is not checked
//     against the bytes before it.
// Logged rows leave as the source's events_logged.jsonl, byte for byte; when
// the mask would change one (in a source without a redaction row), none leave,
// and the manifest counts them withheld by the operator.
//
// Then three rows of the re-export's own, chained from the source's last
// position: `system:bundle_reexported` (the provenance: the verdict the import
// reached, the source's key fingerprints, its manifest and its seal), the
// redaction row and the seal. A source that is itself a re-export (v6) is
// refused (`source-nested`): one level only.
//
// The new rows are signed by the operator given (`signer`), never by a key of
// the bundle's. A source that is not signed throughout is re-exported unsigned
// (no signature is added), so the re-export never reads better than its
// source: a chain mixing signed and unsigned rows fails authentication.
//
// A body in the body store that is text (an HTTP body, command output) is
// read from the imported copy and masked by the delivery mask a live export
// uses (storedBodyDeliveryMask, B2d-3). Screenshots, casts, artifacts and
// bodies stored as bytes are copied as the import verified them, and the
// manifest lists them in `unredactable`, as a live export lists them. The
// verifier and its wrappers are this app's, never the source's. Raw AI
// transcripts are not carried.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { verifyBundleDir, type VerifiedLine } from '../bundle-verify'
import { writeVerifierFiles, redactionEntries, type ManifestFile } from '../bundle-export'
import { REDACTION_SUBTYPE, SEAL_SUBTYPE, SEAL_VERSION, SOURCE_MANIFEST_PATH, SOURCE_OPERATORS_PATH, SOURCE_SECTION_BUNDLE_VERSION, attachmentRefs, chainedRowCanonical, sealedManifestDigest, sha256Hex, type RedactionEntry, type WithheldTally } from '../evidence-rules'
import { canonicalStringify } from '../db/event-write'
import { deliveryRedactionPolicy } from '../delivery/redact'
import { storedBodyDeliveryMask } from '../delivery/file-mask'
import { BODY_REF_FOR } from '../delivery/body-refs'
import type { DeliverableRow } from '../delivery/deliver'
import type { BodyRef } from '../http-body-store'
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
import { rebuildBundleCompanions } from '../bundle-companions'
import { compareEventOrder } from '../event-order'
import { takeExportSnapshot } from '../export-plan'

export const REEXPORT_SUBTYPE = 'bundle_reexported'
/** 3: the source's export is carried as a source section, its logged rows
 *  with it (B2d-4); 2: text bodies are masked (B2d-3); 1 copied every
 *  attachment as imported. */
export const REEXPORT_VERSION = 3
const UNATTRIBUTED = 'unattributed-export'
/** What a re-export says about itself, in its provenance row. */
export const REEXPORT_NOTE = 'Re-exported from an imported bundle. The lines before this one are the source\'s events.jsonl: its rows with the source\'s hash and signature, or unsigned where the source was, then the source\'s own export rows, its seal last; source/manifest.json and source/operators.json are the source\'s manifest and keys. The verifiers check that section with the source\'s key: the stubs, the withheld counts, the redacted rows and the logged rows are checked against the source\'s seal with the source\'s key. A row this export\'s redaction row names was changed by this re-export\'s mask, which the redaction row declares; that happens only when the source redacted no row, and then what that row holds and which reason each stub gives are the re-exporter\'s claims. The logged rows are the source\'s events_logged.jsonl as it sealed it, or none, counted withheld by the operator, the re-exporter being the operator who withheld them, when the mask would change one. A text body in the body store is masked as a live export masks it. Screenshots, recordings, artifacts and bodies stored as bytes leave as imported, and the manifest lists them in unredactable. An attachment leaves only when a carried row references it by path and sha256; source.uncarriedFiles counts the files left out. This row, the redaction row and the seal are the re-exporter\'s.'

/** The files a re-export writes itself, never copied from the source. */
const REWRITTEN: readonly string[] = Object.freeze(['events.jsonl', 'events_logged.jsonl', 'kinds.json', 'intervals.jsonl', 'operators.json', 'redlog-verify.py', 'verify.sh', 'verify.cmd',
  'README.md', 'manifest.json', 'manifest.sha256', 'manifest.hmac', SOURCE_MANIFEST_PATH, SOURCE_OPERATORS_PATH])

export const REEXPORT_REFUSALS = Object.freeze(['output-not-a-folder', 'output-forbidden', 'view-unreadable', 'view-changed', 'signer-conflict', 'signing-failed',
  'source-sealed-masked', 'source-nested', 'source-inexact', 'source-malformed'] as const)
export type ReexportRefusal = typeof REEXPORT_REFUSALS[number]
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
  /** Told the output folder and the work folder before either holds
   *  anything, so a caller that has to stop the export hard can remove them. */
  onReserved?: (paths: { finalDir: string; work: string }) => void
}

export interface ReexportResult {
  outDir: string
  exportId: string
  /** Delivered rows whose value this re-export's mask changed. */
  remasked: number
  /** Rows in this re-export's redaction row (the source's own stays in the source section). */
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
  // Cancel is checked before it and at every line of the walk (the throw passes
  // through verifyBundleDir); the attachment digests after the walk are not
  // interruptible.
  cancelled()
  const lines: VerifiedLine[] = []
  const verdict = verifyBundleDir(source, { onLine: (l) => { cancelled(); lines.push(l) } })
  if (verdict.category !== summary.category) throw new ReexportRefused('view-changed')
  let manifestBytes: Buffer, sourceManifest: Row, sourceOperators: Row[], operatorsBytes: Buffer
  try {
    manifestBytes = fs.readFileSync(path.join(source, 'manifest.json'))
    sourceManifest = JSON.parse(manifestBytes.toString('utf8')) as Row
    operatorsBytes = fs.readFileSync(path.join(source, 'operators.json'))
    sourceOperators = JSON.parse(operatorsBytes.toString('utf8')) as Row[]
    if (!Array.isArray(sourceOperators)) throw new Error('operators')
  } catch { throw new ReexportRefused('view-unreadable') }
  // One level only: a source that carries a source section is refused.
  if (sourceManifest.bundleVersion === SOURCE_SECTION_BUNDLE_VERSION || 'source' in sourceManifest) throw new ReexportRefused('source-nested')
  // Every source field this re-export embeds, in the shape the writer
  // writes it, or refused: a view is the source's bytes.
  const shaped = shapeSource(sourceManifest, summary)
  const sourceLogged = { count: lines.filter((l) => l.file === 'events_logged.jsonl').length, digest: shaped.loggedDigest }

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
  let sourceSeal: { exportId: string; rowId: string; rowHash: string; lineSha256: string; manifestSha256: string } | null = null
  /** The source seal's delivery record (FR-113): what it withheld, which the
   *  stubs carried over still are. */
  let sourceDelivery: Row | null = null
  let sourceApproval = false
  /** The source has a redaction row: its rows leave exactly as it sealed them. */
  let sourceRedacts = false
  for (const l of lines) {
    const data = typeof l.row.data === 'string' ? JSON.parse(l.row.data) as Row : null
    if (l.kind === 'source') throw new ReexportRefused('source-nested')
    if (l.kind === 'redacted') sourceRedacts = true
    if (l.kind === 'seal' && data) {
      sourceSeal = { exportId: str(data.exportId), rowId: str(l.row.id), rowHash: hex64(l.row.hash), lineSha256: sha256Hex(l.text), manifestSha256: hex64(data.manifestSha256) }
      sourceDelivery = isObj(data.delivery) ? data.delivery : null
    }
    if (l.kind === 'approval') sourceApproval = true
  }

  const policy = deliveryRedactionPolicy({ denylist: [...opts.denylist], lootValues: [...opts.lootValues] })
  // The saved bodies the mask reads: a file of the source's manifest, found
  // by the ref's sha256 (never its `file`), and checked against it.
  const sourceReal = real(source) ?? source
  const sourceFiles = new Set(arr(sourceManifest.files, obj).map((f) => f.path))
  const readSourceBody = (ref: BodyRef): string | null => {
    if (typeof ref?.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(ref.sha256)) return null
    const rel = `http-bodies/${ref.sha256}.body`
    if (!sourceFiles.has(rel)) return null
    const file = path.join(source, rel)
    let raw: Buffer
    try {
      // Not a link, and not reached through one: the real path is the path.
      if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== path.join(sourceReal, rel)) throw new Error('not the file')
      raw = fs.readFileSync(file)
    } catch { throw new ReexportRefused('view-changed') }
    if (sha256Hex(raw) !== ref.sha256) throw new ReexportRefused('view-changed')
    return ref.encoding === 'base64' ? raw.toString('base64') : raw.toString('utf8')
  }
  const mask = storedBodyDeliveryMask(policy, readSourceBody)
  const exportId = crypto.randomUUID()
  const redactions: RedactionEntry[] = []
  let remasked = 0
  const redactedIds = new Set<string>()

  /** What the mask changes in a row: its masked data and the redaction
   *  entries, or null when it leaves as it is. */
  const maskOf = (l: VerifiedLine): { masked: Row; entries: RedactionEntry[] } | null => {
    const row = l.row
    const stored = typeof row.data === 'string' ? JSON.parse(row.data) as Row : null
    if (!stored || isKeyChangeRow(row, stored)) return null
    const tier = l.file === 'events.jsonl' ? 'chained' : 'logged'
    const out = mask({ id: String(row.id), agentType: String(row.agent_type ?? 'unknown'), tier, timestamp: row.timestamp, data: stored } as unknown as DeliverableRow)
    const masked: Row = { ...out.data }
    delete masked.redactions
    if (canonicalStringify(masked) === canonicalStringify(stored)) return null
    const entries = redactionEntries(String(row.id), stored, masked)
    return entries.length ? { masked, entries } : null
  }
  /** The chained row as it leaves when the mask changes it, with its entries
   *  in the redaction row; null when it leaves as the source wrote it. */
  const deliver = (l: VerifiedLine): string | null => {
    const change = maskOf(l)
    if (!change) return null
    // The source redacted rows: its rows are vouched for by its seal over
    // their bytes, so none can leave changed.
    if (sourceRedacts) throw new ReexportRefused('source-sealed-masked')
    const stored = JSON.parse(l.row.data as string) as Row
    // A value JS cannot hold exactly (an integer beyond 2^53, a lone
    // surrogate) is not re-serialized: refused, until a stub reason for it
    // exists in both verifiers.
    if (inexactPaths(stored).length) throw new ReexportRefused('source-inexact')
    remasked++
    redactions.push(...change.entries)
    redactedIds.add(String(l.row.id))
    return eventText({ ...l.row, data: eventText(change.masked) })
  }
  // The logged rows leave as the source's file, or none: when the mask would
  // change one, a source that redacted rows is refused (as above), and any
  // other leaves them all out, counted withheld.
  const loggedLines = lines.filter((l) => l.file === 'events_logged.jsonl')
  let loggedCarried = true
  for (const l of loggedLines) {
    cancelled()
    if (!maskOf(l)) continue
    if (sourceRedacts) throw new ReexportRefused('source-sealed-masked')
    loggedCarried = false
    break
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
    opts.onReserved?.({ finalDir, work })
    mkdirPrivate(work)
    // events.jsonl: the source's positions, then the provenance row.
    const eventsHash = crypto.createHash('sha256')
    let eventsBytes = 0
    const eventsFd = fs.openSync(path.join(work, 'events.jsonl'), 'wx', 0o600)
    const writeRaw = (b: Buffer): void => {
      fs.writeSync(eventsFd, b)
      eventsHash.update(b)
      eventsBytes += b.length
    }
    const writeLine = (text: string): void => writeRaw(Buffer.from(text + '\n'))
    let count = 0
    /** path + sha256 of every attachment a carried row references. */
    const referenced = new Set<string>()
    /** Bodies a carried row references as bytes, not text: the mask cannot read them. */
    const binaryBodies = new Set<string>()
    /** The carried rows as the companion rebuild reads them, in chain order. */
    const companionRows: CompanionInput[] = []
    let lastHash: string | null = null
    let firstChained: Row | null = null
    /** A carried row: its attachments, and its place in the companion rebuild. */
    const carry = (row: Row, tier: 'chained' | 'logged'): void => {
      const data = typeof row.data === 'string' ? JSON.parse(row.data) as unknown : null
      if (!isObj(data)) return
      for (const ref of attachmentRefs(String(row.agent_type ?? ''), data)) if (!ref.prefix) referenced.add(`${ref.path}\n${ref.sha256}`)
      for (const refKey of new Set(Object.values(BODY_REF_FOR))) {
        const ref = data[refKey]
        if (isObj(ref) && typeof ref.sha256 === 'string' && ref.encoding !== 'text') binaryBodies.add(`http-bodies/${ref.sha256}.body`)
      }
      companionRows.push({ id: String(row.id), timestamp: Number(row.timestamp), rowId: companionRows.length, tier, engagementId: String(row.engagement_id ?? ''),
        sessionId: String(row.session_id ?? ''), agentType: String(row.agent_type ?? ''), data })
    }
    // The source section: the source's events.jsonl, each line as its bytes
    // (from the end of the line before), unless the mask changed it. Its seal
    // ends the section, with a line feed of its own.
    const eventLines = lines.filter((l) => l.file === 'events.jsonl')
    const sourceEventsFd = fs.openSync(path.join(source, 'events.jsonl'), 'r')
    try {
      let from = 0
      for (let i = 0; i < eventLines.length; i++) {
        const l = eventLines[i]
        cancelled()
        const changed = l.kind === 'row' ? deliver(l) : null
        const last = i === eventLines.length - 1
        if (changed !== null) writeLine(changed)
        else if (last) writeLine(l.text)
        else {
          const end = eventLines[i + 1].offset
          const raw = Buffer.alloc(end - from)
          if (fs.readSync(sourceEventsFd, raw, 0, raw.length, from) !== raw.length) throw new ReexportRefused('view-changed')
          writeRaw(raw)
        }
        from = last ? from : eventLines[i + 1].offset
        if (l.kind === 'row') carry(changed !== null ? JSON.parse(changed) as Row : l.row, 'chained')
        if (l.kind === 'row' || l.kind === 'stub') {
          firstChained ??= l.row
          lastHash = (l.row.hash as string | null) ?? null
        }
        count++
      }
    } finally { fs.closeSync(sourceEventsFd) }
    // Unchanged, the section is the source's events.jsonl, which the source's
    // manifest lists: anything else is not the file the import verified.
    if (remasked === 0) {
      const listed = arr(sourceManifest.files, obj).find((f) => f.path === 'events.jsonl')
      if (!listed || listed.sha256 !== eventsHash.copy().digest('hex') || listed.bytes !== eventsBytes) throw new ReexportRefused('view-changed')
    }
    if (loggedCarried) for (const l of loggedLines) carry(l.row, 'logged')
    const sourceLines = count
    const engagementId = str(sourceManifest.engagementId ?? firstChained?.engagement_id ?? '')

    // The files carried: the chain's companions, and each attachment a carried
    // row references by path and sha256. The rest (an attachment only a
    // logged row referenced, a file no row names) are counted, not carried.
    const transcripts = new Set(((sourceManifest.rawAgentTranscripts as { files?: Array<{ path?: unknown }> } | undefined)?.files ?? []).map((f) => String(f.path)))
    const carried: ManifestFile[] = []
    let uncarriedFiles = 0
    for (const f of arr(sourceManifest.files, obj)) {
      if (typeof f.path !== 'string') throw new ReexportRefused('view-unreadable')
      const named = rewrittenNameProblem(f.path)
      if (named === 'rewritten') continue // the source's own copy of a file written here
      if (named === 'case') throw new ReexportRefused('view-unreadable')
      if (transcripts.has(f.path)) continue
      // The import checked every name; checked again before a path is made of it.
      if (relativePathProblem(f.path, IMPORT_LIMITS.depth)) throw new ReexportRefused('view-unreadable')
      const entry = { path: f.path, bytes: cnt(f.bytes), sha256: hex64(f.sha256) }
      if (COMPANIONS.includes(f.path) || referenced.has(`${f.path}\n${entry.sha256}`)) carried.push(entry)
      else uncarriedFiles++
    }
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
        verifiedAt: shaped.verifiedAt,
        signers: shaped.signers,
        keyChanges: shaped.keyChanges,
        manifestSha256: sha256Hex(manifestBytes),
        chainHead: shaped.chainHead,
        seal: sourceSeal,
        transcriptsLeftOut: sourceApproval,
        stubs: shaped.stubs,
        inexact: shaped.inexact,
        logged: { count: sourceLogged.count, loggedDigest: sourceLogged.digest, carried: loggedCarried },
        uncarriedFiles,
      },
      policyVersion: policy.policyVersion,
      description: REEXPORT_NOTE,
    }, lastHash)
    writeLine(JSON.stringify(provenance))
    count++
    const headHash = provenance.hash as string

    // events_logged.jsonl: the source's, byte for byte, which the source's
    // manifest (sealed by the source) vouches for; or empty, the rows withheld.
    if (loggedCarried) fs.copyFileSync(path.join(source, 'events_logged.jsonl'), path.join(work, 'events_logged.jsonl'), fs.constants.COPYFILE_EXCL)
    else fs.writeFileSync(path.join(work, 'events_logged.jsonl'), '', { mode: 0o600, flag: 'wx' })
    // source/manifest.json: the source's manifest, byte for byte.
    fs.mkdirSync(path.join(work, 'source'), { mode: 0o700 })
    fs.writeFileSync(path.join(work, SOURCE_MANIFEST_PATH), manifestBytes, { mode: 0o600, flag: 'wx' })
    // source/operators.json: the keys the source section is checked with, byte for byte.
    fs.writeFileSync(path.join(work, SOURCE_OPERATORS_PATH), operatorsBytes, { mode: 0o600, flag: 'wx' })

    // The files chosen above, as the import verified them.
    const files: ManifestFile[] = []
    // kinds.json and intervals.jsonl, rebuilt from the carried rows only: the
    // logged rows left out leave no trace.
    {
      companionRows.sort(compareEventOrder)
      const intervalsFd = fs.openSync(path.join(work, 'intervals.jsonl'), 'wx', 0o600)
      let kindsJson: string
      try {
        kindsJson = rebuildBundleCompanions(companionRows.map((row) => ({ kind: 'row' as const, row: row as never, reason: 'in-scope' as const, redacted: false })),
          (span) => { fs.writeSync(intervalsFd, eventText(span) + '\n') })
      } finally { fs.closeSync(intervalsFd) }
      fs.writeFileSync(path.join(work, 'kinds.json'), kindsJson, { mode: 0o600, flag: 'wx' })
      files.push(fileEntry(work, 'intervals.jsonl'), fileEntry(work, 'kinds.json'))
    }
    for (const f of carried) {
      cancelled()
      const from = path.join(source, f.path)
      const to = path.join(work, f.path)
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
      files.push(f)
    }
    const operators = signer && !known ? [...sourceOperators, { id: signer.operatorId, name: signer.operatorName, isPrimary: false, createdAt: now, revokedAt: null, signerPubKey: signerKey }] : sourceOperators
    fs.writeFileSync(path.join(work, 'operators.json'), JSON.stringify(operators, null, 2), { mode: 0o600 })
    files.push(fileEntry(work, 'operators.json'))
    files.push(fileEntry(work, 'events_logged.jsonl'))
    files.push(fileEntry(work, SOURCE_MANIFEST_PATH), fileEntry(work, SOURCE_OPERATORS_PATH))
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
    // The logged rows left out are declared withheld by the re-exporter, so
    // both verifiers print them, and the delivery says filtered.
    const loggedLeftOut = loggedCarried ? 0 : sourceLogged.count
    const withheld = {
      chained: shaped.withheld.chained,
      logged: { ...shaped.withheld.logged, operatorExcluded: shaped.withheld.logged.operatorExcluded + loggedLeftOut },
    }
    // As a live export lists them: what the mask cannot read. A text body
    // carried was read by the mask above, so it is not listed.
    const unredactable = files.map((f) => f.path).filter((p) => /^(screenshots|casts|artifacts)\//.test(p) || (p.startsWith('http-bodies/') && binaryBodies.has(p))).sort()
    const manifest: Row = {
      evidence: { kind: 'complete-chain', selection: loggedLeftOut > 0 ? 'filtered' : shaped.selection, sourceChain: shaped.sourceChain },
      bundleVersion: SOURCE_SECTION_BUNDLE_VERSION,
      createdAt: new Date(now).toISOString(),
      hostname: os.hostname(),
      engagementId,
      signedBy: null,
      chainHead: { hash: sha256Hex(headHash + String(count)), eventCount: count },
      lastAnchor: shaped.lastAnchor,
      withheld,
      includedOutOfScope: shaped.includedOutOfScope,
      redacted: { rows: redactedRows },
      unredactable,
      tiers: {
        chained: count + 1 + (redactions.length ? 1 : 0),
        logged: loggedCarried ? sourceLogged.count : 0,
      },
      ...(shaped.attachments ? { attachments: shaped.attachments } : {}),
      ...(shaped.attachmentScopePolicy ? { attachmentScopePolicy: shaped.attachmentScopePolicy } : {}),
      files,
      seal: { exportId },
      omittedAttachments: shaped.omittedAttachments,
      source: { manifest: SOURCE_MANIFEST_PATH, lines: sourceLines },
    }
    // The source's delivery record, as this export's: the same stubs and
    // counts, named for this export and this time. Its policy is this
    // re-export's mask; its scope stays the source's (the provenance row says whose).
    const delivery = sourceDelivery ? deliveryFor(sourceDelivery, { exportId, at: new Date(now).toISOString(), withheld, loggedCarried, policyVersion: policy.policyVersion }) : null
    const seal = newRow({
      subtype: SEAL_SUBTYPE, sealVersion: SEAL_VERSION, exportId, ...(delivery ? { delivery } : {}), bundleVersion: SOURCE_SECTION_BUNDLE_VERSION,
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
  'It carries the source\'s export as a source section: the first lines of events.jsonl',
  'are the source\'s events.jsonl, its seal last, and `source/manifest.json` and',
  '`source/operators.json` are the source\'s manifest and keys. The verifiers check that section with the source\'s key, so the',
  'stubs, the withheld counts, the rows the source redacted and the logged rows are',
  'vouched for by the source\'s seal, and they print the source\'s signer and redaction',
  'policy apart from the re-export\'s. The last rows of events.jsonl are the re-exporter\'s:',
  'a `system:bundle_reexported` row that records the source\'s verdict, key fingerprints,',
  'manifest and seal, the redaction row and the seal.',
  '',
  'Where the source redacted rows, every row leaves exactly as the source sealed it. Where',
  'it did not, the current rules mask the rows as a live export masks them, and the',
  'redaction row declares what they changed; what such a row holds, and which reason each',
  'withheld placeholder gives, are then the re-exporter\'s claims.',
  '',
  'Text bodies (HTTP bodies, command output kept as a file) are masked by the current rules.',
  'Screenshots, recordings, artifacts and bodies stored as bytes are copied as imported, and',
  '`manifest.unredactable` lists them.',
  '',
  'The logged rows (events_logged.jsonl) are the source\'s, byte for byte. When the rules',
  'would change one, none are carried, and the manifest counts them as withheld by the',
  'operator. An attachment is carried only when a carried row references it by path and',
  'sha256; the provenance row counts the files left out.',
  '',
  'This is bundle version 6. A verifier older than this one stops at the version instead',
  'of checking it. Run `bash verify.sh` (or `verify.cmd` on Windows) to check it.',
  'A changed verifier can print anything: if you do not trust how this bundle reached you,',
  'check it with `tools/redlog-verify.py` from the RedLog repository instead.',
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

/** The one writer of event content into the re-export: a source row the mask
 *  changed, its `data`, and the interval spans rebuilt from the carried rows.
 *  Every value it sees has been through redactForDelivery (or is a span made
 *  from rows that have). */
const eventText = (value: unknown): string => JSON.stringify(value)

const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)

/** The loot values of the open view's own rows, as a live export reads them
 *  (lootValuesAt over a snapshot of the read-only database). The view's
 *  database must be the one open (openReadonlyProjectDB). */
export function viewLootValues(): string[] {
  return lootValuesAt(takeExportSnapshot()).values
}

/** The source's own files a re-export copies whatever row references them. */
const COMPANIONS: readonly string[] = Object.freeze(['chain_anchors.json'])
type CompanionInput = { id: string; timestamp: number; rowId: number; tier: 'chained' | 'logged'; engagementId: string; sessionId: string; agentType: string; data: Row }

// Shape checks for the source fields a re-export embeds: anything else is
// refused (`source-malformed`), never carried as found.
const MAX_STRING = 256
const MAX_LIST = 10_000
const malformed = (): never => { throw new ReexportRefused('source-malformed') }
const hex64 = (v: unknown): string => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : malformed())
const cnt = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : malformed())
const str = (v: unknown): string => (typeof v === 'string' && v.length <= MAX_STRING ? v : malformed())
const obj = (v: unknown): Row => (isObj(v) ? v : malformed())
const arr = <T>(v: unknown, each: (x: unknown) => T): T[] => (Array.isArray(v) && v.length <= MAX_LIST ? v.map(each) : malformed())
const opt = <T>(v: unknown, f: (x: unknown) => T): T | null => (v === null || v === undefined ? null : f(v))
const tally = (v: unknown): WithheldTally => {
  const o = obj(v)
  return { operatorExcluded: cnt(o.operatorExcluded), outOfScope: cnt(o.outOfScope), unanswered: cnt(o.unanswered), cleared: cnt(o.cleared) }
}
const chainRef = (v: unknown) => { const o = obj(v); return { hash: hex64(o.hash), eventCount: cnt(o.eventCount) } }

function shapeSource(m: Row, summary: NonNullable<ReturnType<typeof readViewSummary>>) {
  const evidence = obj(m.evidence)
  const selection = evidence.selection === 'all' || evidence.selection === 'filtered' ? evidence.selection : malformed()
  const w = obj(m.withheld)
  const tiers = obj(m.tiers)
  const att = opt(m.attachments, (v) => {
    const a = obj(v)
    return {
      excludedByOperator: arr(a.excludedByOperator, str),
      casts: arr(a.casts, (c) => { const o = obj(c); return { path: str(o.path), targets: arr(o.targets, str), attribution: str(o.attribution) } }),
      artifacts: cnt(a.artifacts),
    }
  })
  const policy = opt(m.attachmentScopePolicy, (v) => {
    const p = obj(v), sh = obj(p.screenshots), ca = obj(p.casts), hb = obj(p.httpBodies)
    return {
      screenshots: { included: cnt(sh.included), excludedOutOfScope: cnt(sh.excludedOutOfScope), unattributed: cnt(sh.unattributed) },
      casts: { included: cnt(ca.included), scopeFiltered: ca.scopeFiltered === false ? false as const : malformed(), reason: str(ca.reason) },
      httpBodies: { included: cnt(hb.included), excludedOutOfScope: cnt(hb.excludedOutOfScope) },
    }
  })
  return {
    selection,
    sourceChain: opt(evidence.sourceChain, chainRef),
    chainHead: opt(m.chainHead, chainRef),
    lastAnchor: opt(m.lastAnchor, (v) => {
      const a = obj(v)
      return { id: str(a.id), headHash: hex64(a.headHash), eventCount: cnt(a.eventCount), status: str(a.status), createdAt: cnt(a.createdAt) }
    }),
    withheld: { chained: tally(w.chained), logged: tally(w.logged) },
    includedOutOfScope: m.includedOutOfScope === undefined ? 0 : cnt(m.includedOutOfScope),
    attachments: att,
    attachmentScopePolicy: policy,
    omittedAttachments: m.omittedAttachments === undefined ? [] : arr(m.omittedAttachments, (v) => { const o = obj(v); return { path: str(o.path), reason: str(o.reason) } }),
    loggedDigest: opt(tiers.loggedDigest, (v) => { const d = obj(v); return { count: cnt(d.count), sha256: hex64(d.sha256) } }),
    verifiedAt: cnt(summary.completedAt),
    signers: arr(summary.signers, (v) => { const o = obj(v); return { fingerprint: hex64(o.fingerprint), operatorId: str(o.operatorId) } }),
    keyChanges: arr(summary.keyChanges, (v) => {
      const o = obj(v)
      return { operatorId: str(o.operatorId), previous: opt(o.previous, hex64), next: hex64(o.next), endorsed: o.endorsed === true }
    }),
    stubs: cnt(summary.stubs),
    inexact: cnt(summary.inexact),
  }
}

/** The source seal's delivery record as this export's: renamed for it, its
 *  policy this re-export's, and the logged rows left out (when they are)
 *  counted as withheld and none delivered. */
function deliveryFor(source: Row, at: { exportId: string; at: string; withheld: { chained: WithheldTally; logged: WithheldTally }; loggedCarried: boolean; policyVersion: string }): Row {
  const d = JSON.parse(JSON.stringify(source)) as Row
  const result = obj(d.result)
  result.withheld = at.withheld
  if (!at.loggedCarried && isObj(result.delivered)) result.delivered = { ...result.delivered, logged: 0 }
  const basis = isObj(d.basis) ? { ...d.basis, policyVersion: at.policyVersion } : d.basis
  return { ...d, ...(basis === undefined ? {} : { basis }), exportId: at.exportId, at: at.at, destination: 'folder' }
}

/** What stops a view's re-export, known before it runs: a source that is
 *  itself a re-export carrying its source's export (refused as
 *  `source-nested`; reexportView checks it again). Read from the view's
 *  verified manifest only; null when nothing is known to. */
export function reexportPrecheck(viewDir: string): 'source-nested' | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(viewDir, 'bundle', 'manifest.json'), 'utf8')) as Row
    return m.bundleVersion === SOURCE_SECTION_BUNDLE_VERSION || 'source' in m ? 'source-nested' : null
  } catch { return null }
}
