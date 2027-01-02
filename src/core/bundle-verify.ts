// The in-app reading of an evidence bundle: the same rules, the same order and
// the same exit codes as tools/redlog-verify.py, which is what a recipient
// runs. Every bundle the app writes is put through this before it is handed
// over (bundle-export.ts), and test/evidence-vectors.test.ts runs both
// verifiers over the same tampered bundles and requires the same verdict.

import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { verifyEventSignature } from './signing'
import { claimsGapContract, gapShapeProblem } from './gap-contract'
import { handoffMessage, isKeyChangeRow, keyFingerprint, KeyLedger, parseSignerKeys, strictIntegerBounds, type KeyChange, type SignerKey } from './signer-keys'
import {
  ATTACHMENT_DIRS, NEWEST_BUNDLE_VERSION, SOURCE_MANIFEST_PATH, SOURCE_OPERATORS_PATH, SOURCE_SECTION_BUNDLE_VERSION, sourceLines, type SourceSectionReport, RAW_TRANSCRIPT_APPROVAL_SUBTYPE, REDACTION_SUBTYPE, SEAL_SUBTYPE, SEAL_VERSION, VERIFY_EXIT, V5_EVIDENCE_KEYS, V5_MANIFEST_KEYS, V5_REQUIRED_FILES, V6_MANIFEST_KEYS,
  attachmentRefs, authenticationVerdict, chainedRowCanonical, countKeyOf, emptyTally, filteredLine, idListDigest, looksLikeStub,
  rawTranscriptLine, rawTranscriptManifestProblem, readRawTranscriptApproval, fractionalNumberPaths, duplicateJsonKeys, keyForMessage, readRedactionRecord, readTally, receiverProvenance, redactedLine, redactionEntryProblem, sameTally, sealedManifestDigest, sha256Hex, stubProblem, withheldLine,
  type AttachmentRef, type ProvenanceCounts, type RawTranscriptApproval, type RedactionRecord, type StubReason, type VerifyCategory, type WithheldTally
} from './evidence-rules'
import { canonicalStringify } from './db/event-write'
import { compareCodeUnits } from './code-unit-order'

export interface BundleVerifyOptions {
  hashOnly?: boolean
  /** Treat a bundle without a seal as a seal failure (exit 5). */
  requireSeal?: boolean
  /** The exporter checking what it just wrote: file digests are taken from
   *  the manifest it computed them for, and the logged tier is not re-read. */
  selfCheck?: boolean
  /** C3.2(a): a path the manifest or an approval row names that would leave
   *  the bundle folder (absolute, a drive letter, a `..` component) is
   *  treated as absent instead of opened. Changes no verdict on a bundle the
   *  app wrote, whose paths are all inside it. */
  confine?: boolean
  /** C3.2(a), #315 gap 2: each line as this verifier read it, with its kind
   *  from its position (never from its content), so the import builds from
   *  exactly what was verified. Called during the walk; the verdict says
   *  whether to keep what it built. */
  onLine?: (line: VerifiedLine) => void
}

/** A line of events.jsonl or events_logged.jsonl, as the verifier read it. */
export interface VerifiedLine {
  file: 'events.jsonl' | 'events_logged.jsonl'
  /** 1-based, counting non-blank lines, as the problem messages do. */
  n: number
  /** The byte offset in its file where the line starts. */
  offset: number
  text: string
  row: Record<string, unknown>
  /** `stub`: a withheld row's four keys. `redacted`, `approval`, `seal`: this
   *  export's own rows after its boundary. `source` (v6): the source's rows
   *  after its boundary, carried in the source section. `row`: any other. */
  kind: 'row' | 'stub' | 'redacted' | 'approval' | 'seal' | 'source'
}

export interface BundleVerdict {
  exitCode: number
  category: VerifyCategory
  /** why the verdict is not `verified`, one line each */
  problems: string[]
  seal: 'sealed' | 'not-sealed' | 'mismatch'
  attachments: {
    bound: string[]
    boundUnverifiedRow: string[]
    unbound: string[]
    mismatched: string[]
    omittedDeclared: Array<{ path: string; reason: string }>
    missingUndeclared: string[]
    unlisted: string[]
  }
  /** Receiver provenance of every delivered row (Spec 071 FR-022–024). It
   *  never changes `category` or `exitCode`. null when the verdict was
   *  reached before every row was read, where tools/redlog-verify.py prints
   *  no report. */
  provenance: ProvenanceCounts | null
  /** v5 (Spec 077 FR-043, FR-114): what was withheld, as the stubs and the
   *  manifest say, and the lines both verifiers print for it. Withholding
   *  never changes `category` or `exitCode`. Absent for earlier versions
   *  (their verdicts are pinned as they were) and null when the verdict came
   *  before the counts were checked. */
  withheld?: { chained: WithheldTally; logged: WithheldTally; selection: 'all' | 'filtered'; stubs: number; positions: number; lines: string[] } | null
  /** v5 (Spec 077 FR-053): the delivered rows the export declared redacted,
   *  when its `system.redacted` row was read and every declared leaf matched. */
  redacted?: { rows: number; policyVersion: string; line: string }
  /** v5 (Spec 080): the AI transcripts the bundle carries by the operator's
   *  approval, when the approval row was read and every file matched it. */
  rawTranscripts?: { approvalId: string; operatorId: string; files: number; policyVersion: string; line: string }
  /** Spec 073 FR-039: the signing-key changes the chain records, and the lines
   *  both verifiers print for them. Absent when there is none, which is every
   *  bundle from before key history. */
  keyChanges?: { changes: KeyChange[]; unendorsedSigned: number; lines: string[] }
  /** v6 (B2d-4): the source section, checked with the source's key, and the
   *  lines both verifiers print for it. Absent before v6, and when a check of
   *  the section failed. */
  source?: SourceSectionReport & { lines: string[] }
}

/** The report line for one key change; tools/redlog-verify.py prints the same. */
function keyChangeLine(c: KeyChange): string {
  const was = c.previousFingerprint === null ? 'no previous key'
    : `${c.endorsed ? 'endorsed' : 'not endorsed'} by the previous key sha256:${c.previousFingerprint}`
  const back = c.returnsToKeyUsedUntil === null ? ''
    : `; returns to a key used earlier (sha256:${c.fingerprint}, last used until ${new Date(c.returnsToKeyUsedUntil).toISOString()})`
  return `Key change       : ${c.operatorId} at ${new Date(c.at).toISOString()} to sha256:${c.fingerprint}; ${was}${back}`
}

/** v4 manifest fields. Anything else in a v4 manifest is a field this
 *  verifier would be ignoring, so it refuses rather than passes. */
const V4_MANIFEST_KEYS = new Set([
  'evidence', 'bundleVersion', 'createdAt', 'hostname', 'engagementId', 'signedBy', 'chainHead', 'lastAnchor',
  'sanitized', 'sanitizedOutOfScope', 'personalDropped', 'doNotExportDropped', 'exportPlan', 'tiers', 'attachments',
  'attachmentScopePolicy', 'eventSourceBreakdown', 'rawAgentTranscripts', 'files', 'seal', 'omittedAttachments'
])
/** The seal's own fields, plus the two receiver keys a seal row can carry.
 *  They are not seal fields and nothing in the seal check reads them;
 *  refusing them refused every seal written with them.
 *   - `_ingest`: the receiver stamps every new row (Spec 071 FR-005).
 *   - `_clock_anomaly`: insertEvent adds it to any chained row written while
 *     the clock is off (NTP offset past 30 s, monotonic regression).
 *  No other: insertEvent adds `_raw` only for an envelope carrying raw bytes
 *  and `_source_time_rejected` only for a producer-supplied time, and
 *  writeExportSeal passes neither. Anything else is a seal format this
 *  verifier does not know. tools/redlog-verify.py holds the same set.
 *  `delivery` is the delivery record (Spec 077 FR-113) a planned bundle's seal
 *  carries; version 1 is the only one read. */
const SEAL_DATA_KEYS = new Set(['subtype', 'sealVersion', 'exportId', 'bundleVersion', 'manifestSha256', 'events', 'description',
  'delivery', '_ingest', '_clock_anomaly'])
const SEAL_EVENTS_KEYS = new Set(['count', 'bytes', 'sha256', 'headHash'])

type Row = Record<string, unknown>
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

function hashFile(file: string, limit = Infinity): { sha256: string; bytes: number } {
  const fd = fs.openSync(file, 'r')
  const h = crypto.createHash('sha256'), buf = Buffer.allocUnsafe(64 * 1024)
  let bytes = 0
  try {
    for (;;) {
      const want = Math.min(buf.length, limit - bytes)
      if (want <= 0) break
      const n = fs.readSync(fd, buf, 0, want, null)
      if (n <= 0) break
      h.update(buf.subarray(0, n)); bytes += n
    }
  } finally { fs.closeSync(fd) }
  return { sha256: h.digest('hex'), bytes }
}

/** Each non-blank line with the byte offset it starts at. */
function* lines(file: string): Generator<{ offset: number; text: string }> {
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.allocUnsafe(1 << 20)
  let carry = Buffer.alloc(0), carryAt = 0
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      const chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : Buffer.from(buf.subarray(0, n))
      let start = 0
      for (let nl = chunk.indexOf(0x0a); nl >= 0; nl = chunk.indexOf(0x0a, start)) {
        const text = chunk.subarray(start, nl).toString('utf8').trim()
        if (text) yield { offset: carryAt + start, text }
        start = nl + 1
      }
      carry = chunk.subarray(start); carryAt += start
    }
    const tail = carry.toString('utf8').trim()
    if (tail) yield { offset: carryAt, text: tail }
  } finally { fs.closeSync(fd) }
}

function parseLine(file: string, n: number, text: string): Row {
  let row: Row
  // The line number only: the JSON engine's message can quote the line.
  try { row = JSON.parse(text) as Row } catch { throw new BundleMalformed(`malformed ${file} at line ${n}: not JSON`) }
  // JSON.parse keeps the last of two equal keys and SQLite's json_extract the
  // first, so a row with one would mean two things; the writer never writes
  // one. Same rule as tools/redlog-verify.py _iter_lines.
  const twice = duplicateJsonKeys(text)
  if (!twice.length && row && typeof row === 'object' && typeof row.data === 'string') {
    // Scanned only once JSON.parse accepts it: the scanner reads valid JSON.
    // Data that is not JSON is judged where it is read.
    let valid = true
    try { JSON.parse(row.data) } catch { valid = false }
    if (valid) twice.push(...duplicateJsonKeys(row.data))
  }
  if (twice.length) throw new BundleMalformed(`malformed ${file} at line ${n}: a key is written twice: ${keyForMessage(twice[0])}`)
  return row
}
/** A line that is not what the writer writes. Its message is this file's
 *  text alone (a file name, a line number, a key through keyForMessage),
 *  never the JSON engine's, which can quote the line. */
class BundleMalformed extends Error {}

/** False when `file` is not under `dir`, or when any part of it below `dir`
 *  is a link (lstat reports a Windows junction as one too). Each part is
 *  looked at with lstat from `dir` down, so no link is followed to find out;
 *  a part that does not exist ends the walk, and the caller finds the file
 *  missing. As tools/redlog-verify.py's `_link_free`. */
function linkFree(dir: string, file: string): boolean {
  const rel = path.relative(dir, file)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false
  let cur = dir
  for (const part of rel.split(path.sep)) {
    if (!part) continue
    cur = path.join(cur, part)
    const st = fs.lstatSync(cur, { throwIfNoEntry: false })
    if (!st) return true
    if (st.isSymbolicLink()) return false
  }
  return true
}
/** `file` exists and can be reached without following a link. */
const present = (dir: string, file: string): boolean => linkFree(dir, file) && fs.existsSync(file)

/** `rel` under `dir`, or null when it would leave it: through a link always,
 *  and by its name (absolute, a drive letter, `..`) when `confine` is on. */
function inBundle(dir: string, rel: string, opts: BundleVerifyOptions): string | null {
  if (opts.confine && (path.isAbsolute(rel) || /^[a-z]:/i.test(rel) || rel.split(/[\\/]/).includes('..'))) return null
  const file = path.join(dir, rel)
  return linkFree(dir, file) ? file : null
}

function parsedData(row: Row): unknown {
  if (typeof row.data !== 'string') return row.data
  try { return JSON.parse(row.data) } catch { return row.data }
}

export function verifyBundleDir(dir: string, opts: BundleVerifyOptions = {}): BundleVerdict {
  const attachments: BundleVerdict['attachments'] = { bound: [], boundUnverifiedRow: [], unbound: [], mismatched: [], omittedDeclared: [], missingUndeclared: [], unlisted: [] }
  const verdict = (category: VerifyCategory, problems: string[], seal: BundleVerdict['seal'] = 'not-sealed', provenance: ProvenanceCounts | null = null,
    withheld?: BundleVerdict['withheld'], redacted?: BundleVerdict['redacted']): BundleVerdict =>
    ({ exitCode: VERIFY_EXIT[category], category, problems, seal, attachments, provenance, ...(withheld === undefined ? {} : { withheld }), ...(redacted ? { redacted } : {}) })
  try { return verify(dir, opts, attachments, verdict) }
  catch (e) {
    // Python's malformed events.jsonl line exits 1 with its message.
    if (e instanceof BundleMalformed) return verdict('failed', [e.message])
    throw e
  }
}

function verify(dir: string, opts: BundleVerifyOptions, attachments: BundleVerdict['attachments'],
  verdict: (c: VerifyCategory, p: string[], s?: BundleVerdict['seal'], prov?: ProvenanceCounts, w?: BundleVerdict['withheld'], r?: BundleVerdict['redacted']) => BundleVerdict): BundleVerdict {
  const manifestPath = path.join(dir, 'manifest.json'), eventsPath = path.join(dir, 'events.jsonl')
  // A bundle's files are read only where no part of the path is a link.
  if (!present(dir, manifestPath)) return verdict('malformed', ['manifest.json missing'])
  if (!present(dir, eventsPath)) return verdict('malformed', ['events.jsonl missing'])
  let manifest: Record<string, unknown>
  let manifestText = ''
  try { manifestText = fs.readFileSync(manifestPath, 'utf8'); manifest = JSON.parse(manifestText) } catch { return verdict('malformed', ['manifest.json unreadable']) }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return verdict('malformed', ['manifest.json unreadable'])
  try {
    const checksumPath = path.join(dir, 'manifest.sha256')
    if (!linkFree(dir, checksumPath)) throw new Error('a link')
    const declared = fs.readFileSync(checksumPath, 'utf8').split(/\s+/)[0]
    if (!declared) throw new Error('empty')
    if (declared !== sha256Hex(fs.readFileSync(manifestPath))) return verdict('failed', ['manifest checksum mismatch'])
  } catch { return verdict('failed', ['manifest checksum missing or malformed']) }

  // ── Version: refuse what this verifier does not understand ────────────────
  const version = manifest.bundleVersion
  if (!isInt(version)) return verdict('malformed', ['bundleVersion missing or not an integer'])
  if (version > NEWEST_BUNDLE_VERSION) return verdict('malformed', [`UNSUPPORTED: bundle version ${version} is newer than this verifier understands (up to ${NEWEST_BUNDLE_VERSION}); nothing was verified`])
  // v4 and v5 are both sealed and declare their omissions; v5 adds stubs; v6
  // is v5 with a source section (a re-export, B2d-4).
  const v4 = version >= 4
  const v5 = version >= 5
  const v6 = version >= SOURCE_SECTION_BUNDLE_VERSION
  let sealId: string | null = null
  if (v4) {
    const known = v6 ? V6_MANIFEST_KEYS : v5 ? V5_MANIFEST_KEYS : V4_MANIFEST_KEYS
    const unknown = Object.keys(manifest).filter((k) => !known.has(k)).sort()
    if (unknown.length) return verdict('malformed', [`UNSUPPORTED: manifest field(s) this verifier does not understand: ${unknown.join(', ')}; nothing was verified`])
    const seal = manifest.seal as Record<string, unknown> | undefined
    if (!seal || typeof seal !== 'object' || !(typeof seal.exportId === 'string' || seal.exportId === null)) return verdict('malformed', ['v4 manifest has no valid seal block'])
    sealId = seal.exportId as string | null
    const om = manifest.omittedAttachments
    if (!Array.isArray(om) || om.some((o) => !o || typeof o.path !== 'string' || typeof o.reason !== 'string')) return verdict('malformed', ['v4 manifest has no valid omittedAttachments list'])
  }

  // ── v5: the withheld counts and the selection (FR-042 items 3 and 6) ──────
  let declaredWithheld: { chained: WithheldTally; logged: WithheldTally } | null = null
  let declaredRedacted = 0
  let selection: 'all' | 'filtered' = 'all'
  if (v5) {
    const ev = manifest.evidence
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return verdict('malformed', ['v5 manifest has no valid evidence declaration'])
    const evUnknown = Object.keys(ev).filter((k) => !V5_EVIDENCE_KEYS.has(k)).sort()
    const kindV5 = (ev as Record<string, unknown>).kind
    if (evUnknown.length || kindV5 !== 'complete-chain') {
      return verdict('malformed', [`UNSUPPORTED: v5 evidence ${kindV5 === 'complete-chain' ? `field(s) ${evUnknown.join(', ')}` : `kind ${JSON.stringify(kindV5)}`} is not one this verifier understands; nothing was verified`])
    }
    const sel = (ev as Record<string, unknown>).selection
    if (sel !== 'all' && sel !== 'filtered') return verdict('malformed', ['v5 manifest evidence.selection is neither all nor filtered'])
    selection = sel
    const w = manifest.withheld as Record<string, unknown> | undefined
    const chained = readTally(w?.chained), logged = readTally(w?.logged)
    if (!w || typeof w !== 'object' || Array.isArray(w) || Object.keys(w).sort().join() !== 'chained,logged' || !chained || !logged) {
      return verdict('malformed', ['v5 manifest has no valid withheld counts'])
    }
    declaredWithheld = { chained, logged }
    const red = manifest.redacted as Record<string, unknown> | undefined
    if (!red || typeof red !== 'object' || Array.isArray(red) || Object.keys(red).join() !== 'rows' || !isInt(red.rows) || red.rows < 0) {
      return verdict('malformed', ['v5 manifest has no valid redacted count'])
    }
    declaredRedacted = red.rows
    const tiersV5 = (manifest.tiers ?? {}) as Record<string, unknown>
    if (!isInt(tiersV5.chained) || !isInt(tiersV5.logged)) return verdict('malformed', ['v5 manifest has no valid per-tier counts'])
    const listedFiles = new Set(Array.isArray(manifest.files) ? (manifest.files as Array<Record<string, unknown>>).map((f) => f?.path) : [])
    const unlistedRequired = V5_REQUIRED_FILES.filter((f) => !listedFiles.has(f))
    if (unlistedRequired.length) return verdict('malformed', [`v5 bundle does not list ${unlistedRequired.join(', ')} in its manifest files`])
  }

  // ── v6: the source section's declaration and the source's manifest ───────
  let source: SourceManifest | null = null
  if (v6) {
    const read = readSourceSection(dir, manifest)
    if (typeof read === 'string') return verdict('malformed', [`UNSUPPORTED: ${read}; nothing was verified`])
    if ('failed' in read) return verdict('failed', [read.failed])
    source = read
  }

  // ── Evidence kind and boundary declarations (unchanged since v3) ──────────
  const evidence = (manifest.evidence ?? {}) as Record<string, unknown>
  const kind = evidence.kind ?? 'complete-chain'
  if (kind !== 'complete-chain' && kind !== 'projection') return verdict('failed', ['unknown evidence kind'])
  const projection = kind === 'projection'
  const transformedList = evidence.transformedEventIds ?? []
  if (!Array.isArray(transformedList) || transformedList.some((v) => typeof v !== 'string')
    || new Set(transformedList).size !== transformedList.length || (!projection && transformedList.length)) {
    return verdict('failed', ['invalid transformed event identities'])
  }
  const transformed = new Set(transformedList as string[])
  const tiers = (manifest.tiers ?? {}) as Record<string, unknown>
  if (projection && (['chained', 'logged'] as const).some((t) => !isInt(tiers[t]) || (tiers[t] as number) < 0)) {
    return verdict('failed', ['projection requires declared per-tier counts'])
  }
  const sealCount = v4 && sealId ? 1 : 0
  const sourceChain = (evidence.sourceChain ?? { eventCount: 0 }) as Record<string, unknown>
  if (projection && (!isInt(sourceChain.eventCount) || sourceChain.eventCount < (tiers.chained as number) - sealCount)) {
    return verdict('failed', ['invalid projection source boundary'])
  }

  // ── Locate this export's seal: the last row, naming the manifest's id ─────
  let sealLine: { offset: number; row: Row } | null = null
  /** `n`: the line's number, as the main pass below counts them. */
  let lastLine: { offset: number; text: string; n: number } | null = null
  let lineBefore: { offset: number; text: string; n: number } | null = null
  let lineBefore2: { offset: number; text: string; n: number } | null = null
  let lineCount = 0
  /** v6: the source's last three lines (its seal last), as the main pass counts them. */
  const sourceTail: Array<{ offset: number; text: string; n: number }> = []
  for (const l of lines(eventsPath)) {
    lineBefore2 = lineBefore; lineBefore = lastLine; lastLine = { ...l, n: ++lineCount }
    if (source && lineCount <= source.lines && lineCount > source.lines - 3) sourceTail.push(lastLine)
  }
  /** The row of `line` and its data, when it is the `system` row of `subtype`
   *  of this export, or of the export `exportId` names (v6: the source's). */
  const exportRow = (line: { text: string; n: number }, subtype: string, exportId: unknown = sealId): { row: Row; data: Record<string, unknown> } | null => {
    const row = parseLine('events.jsonl', line.n, line.text)
    const d = parsedData(row) as Record<string, unknown> | null
    return row.agent_type === 'system' && d && typeof d === 'object' && !Array.isArray(d) && d.subtype === subtype && d.exportId === exportId ? { row, data: d } : null
  }
  if (v4 && sealId && lastLine) {
    const found = exportRow(lastLine, SEAL_SUBTYPE)
    if (found) sealLine = { offset: lastLine.offset, row: found.row }
  }
  // v5 (FR-053): the line just before the seal, when it is this export's
  // redaction row. Like the seal it follows the boundary, so it is exempt from
  // linking to the row before it; the seal's `events` commitment covers it.
  let redactionOffset: number | null = null
  let redaction: RedactionRecord | null = null
  if (v5 && sealLine && lineBefore) {
    const found = exportRow(lineBefore, REDACTION_SUBTYPE)
    if (found) {
      const read = readRedactionRecord(found.data)
      if (typeof read === 'string') {
        return read.includes('does not understand') ? verdict('malformed', [`UNSUPPORTED: ${read}; nothing was verified`]) : verdict('failed', [`REDACTION MALFORMED: ${read}`])
      }
      redactionOffset = lineBefore.offset
      redaction = read
    }
  }
  // Spec 080: the operator's approval of the AI transcripts this export
  // carries, the line before the redaction row (or before the seal when there
  // is none). Exempt from linking like them; its hash and signature are checked.
  let approvalOffset: number | null = null
  let approval: RawTranscriptApproval | null = null
  let approvalRow: Row | null = null
  const approvalLine = redactionOffset !== null ? lineBefore2 : lineBefore
  if (v5 && sealLine && approvalLine) {
    const found = exportRow(approvalLine, RAW_TRANSCRIPT_APPROVAL_SUBTYPE)
    if (found) {
      // The writer writes integers only; a fraction or exponent is an edit, and
      // JSON.parse would read `1.0` as 1 where Python reads a float.
      const fractional = typeof found.row.data === 'string' ? fractionalNumberPaths(found.row.data) : []
      if (fractional.length) return verdict('failed', [`RAW TRANSCRIPT APPROVAL MALFORMED: the approval row has a number that is not an integer at ${fractional[0]}`])
      // JSON.parse keeps the last of two equal keys; the writer never writes one.
      const twice = typeof found.row.data === 'string' ? duplicateJsonKeys(found.row.data) : []
      if (twice.length) return verdict('failed', [`RAW TRANSCRIPT APPROVAL MALFORMED: the approval row has a key written twice: ${keyForMessage(twice[0])}`])
      const read = readRawTranscriptApproval(found.data)
      if (typeof read === 'string') {
        return read.includes('does not understand') ? verdict('malformed', [`UNSUPPORTED: ${read}; nothing was verified`]) : verdict('failed', [`RAW TRANSCRIPT APPROVAL MALFORMED: ${read}`])
      }
      approvalOffset = approvalLine.offset
      approval = read
      approvalRow = found.row
    }
  }
  // v6: the source's rows after its boundary, the last lines of the source section.
  let sourceRows: SourceRows | null = null
  if (source) {
    const located = locateSourceRows(source, sourceTail, (line, subtype) => exportRow(line, subtype, source!.exportId))
    if (typeof located === 'string') return located.startsWith('UNSUPPORTED') ? verdict('malformed', [located]) : verdict('failed', [located])
    sourceRows = located
  }
  const sourceOffsets = new Set(sourceRows?.offsets ?? [])
  const sourceRedactedIds = new Set(sourceRows?.redaction?.replacements.map((e) => e.event) ?? [])
  /** The parsed `data` of each delivered row the source's redaction row names. */
  const sourceRedactedData = new Map<string, unknown>()
  /** The source's chain positions: their full rows' ids, the stubs, and the hash of the last. */
  const sourcePositionIds = new Set<string>()
  const sourceStubTally = emptyTally()
  const sourceStubIds: string[] = []
  let sourceHead: string | null = null
  let sourceSigner: SourceSectionReport['signer'] | null = null
  /** Rows only the source's seal vouches for (its redacted rows), for the attachment check. */
  const sourceVouched: Array<{ row: Row; data: unknown }> = []
  const redactedIds = new Set(redaction?.replacements.map((e) => e.event) ?? [])
  /** The parsed `data` of each delivered row the redaction row names. */
  const redactedData = new Map<string, unknown>()

  // ── Walk the chained tier ─────────────────────────────────────────────────
  const loaded = loadOperators(dir)
  if ('error' in loaded) return verdict('failed', [`operators.json: malformed: ${loaded.error}`])
  const operators = loaded.keys
  // Spec 073 FR-039: each operator starts at its first key and follows the
  // chain's key-change rows; operators.json's periods must equal what they give.
  const ledger = new KeyLedger(new Map([...operators].map(([op, keys]) => [op, keys[0]?.publicKey ?? null])))
  /** Operators whose key in force came from a change its previous key did not endorse. */
  const unendorsedNow = new Set<string>()
  let unendorsedSigned = 0
  const seen = new Set<string>()
  let walked = 0, expectedPrev: string | null = null, lastHash: string | null = null
  /** hash of the row the seal follows in events.jsonl */
  let hashBeforeSeal: string | null = null
  let unsigned = 0, noPubKey = 0, anySignature = false, firstUnsigned: string | null = null
  const verifiedRows: Array<{ row: Row; data: unknown }> = []
  const unverifiedRows: Array<{ row: Row; data: unknown }> = []
  const stubTally = emptyTally()
  const stubIds: string[] = []
  let lineNo = 0
  for (const l of lines(eventsPath)) {
    lineNo++
    const row = parseLine('events.jsonl', lineNo, l.text)
    walked++
    const rid = row.id
    if (typeof rid !== 'string' || seen.has(rid)) return verdict('failed', [`missing or duplicate event identity: ${String(rid)}`])
    seen.add(rid)
    const isSeal = sealLine !== null && l.offset === sealLine.offset
    const isRedaction = redactionOffset !== null && l.offset === redactionOffset
    const isApproval = approvalOffset !== null && l.offset === approvalOffset
    if (isApproval || (isRedaction && approvalOffset === null) || (isSeal && redactionOffset === null && approvalOffset === null)) hashBeforeSeal = lastHash
    /** v6: one of the source's own rows after its boundary. */
    const isSourceRow = sourceOffsets.has(l.offset)
    /** One of this export's own rows after its boundary, or the source's. */
    const isExportRow = isSeal || isRedaction || isApproval || isSourceRow
    const inSource = source !== null && lineNo <= source.lines
    // FR-043: a stub's link is checked; its hash is not recomputed and it has
    // no signature. The next row's prev_hash (or the seal's headHash and the
    // chain head, for the last position) is what proves it.
    opts.onLine?.({ file: 'events.jsonl', n: lineNo, offset: l.offset, text: l.text, row,
      kind: isSeal ? 'seal' : isRedaction ? 'redacted' : isApproval ? 'approval' : isSourceRow ? 'source' : v5 && looksLikeStub(row) ? 'stub' : 'row' })
    if (v5 && !isExportRow && looksLikeStub(row)) {
      const problem = stubProblem(row)
      if (problem) return verdict('failed', [`STUB MALFORMED at line ${lineNo}: ${problem}`])
      if (row.prev_hash !== expectedPrev) return verdict('failed', [`CHAIN BROKEN at event ${rid}: prev_hash mismatch`])
      stubTally[countKeyOf(row.withheld as StubReason)]++
      stubIds.push(rid)
      if (inSource) { sourceStubTally[countKeyOf(row.withheld as StubReason)]++; sourceStubIds.push(rid); sourceHead = row.hash as string }
      expectedPrev = row.hash as string; lastHash = row.hash as string
      continue
    }
    // The seal is exempt from linking to the row before it: rows recorded
    // between the export boundary and the seal are not in the bundle. What it
    // follows is checked against its own `events` commitment instead.
    if (!projection && !isExportRow && row.prev_hash !== expectedPrev) {
      return verdict('failed', [`CHAIN BROKEN at event ${rid}: prev_hash mismatch`])
    }
    const stored = row.hash
    if (!stored) return verdict('failed', [`CHAIN BROKEN at event ${rid}: row has no stored hash`])
    if (row.signature) anySignature = true
    const data = parsedData(row)
    // #4: a row that claims the gap contract is exported whatever the scope
    // or a mark says, so it must be exactly the content-free shape.
    if (!isExportRow && claimsGapContract(row.agent_type, data)) {
      const problem = gapShapeProblem(data)
      if (problem) return verdict('failed', [`CAPTURE GAP INVALID at event ${rid}: ${problem}`])
    }
    // Without operators.json there is no first key to follow, so a key change
    // is a signed row that cannot be checked, as every other one.
    const keyChange = loaded.readable && !isExportRow && isKeyChangeRow(row, data)
    // A key change is read for what it says, so it must arrive as written.
    if (keyChange && (redactedIds.has(rid) || sourceRedactedIds.has(rid) || transformed.has(rid))) return verdict('failed', [`KEY CHANGE INVALID at event ${rid}: the row was not delivered as written`])
    if (inSource && !isSourceRow) { sourcePositionIds.add(rid); sourceHead = stored as string }
    // v6: a row the source redacted is checked as one the export redacted,
    // against the source's redaction row (after the walk).
    if (!isExportRow && sourceRedactedIds.has(rid) && !redactedIds.has(rid)) {
      sourceRedactedData.set(rid, data)
      sourceVouched.push({ row, data })
      expectedPrev = stored as string; lastHash = stored as string
      continue
    }
    // FR-053: a redacted row's link is checked; its hash and signature cover
    // bytes that were not delivered, so neither is checked. What was
    // delivered in its place is checked against the redaction row below.
    if (!isExportRow && redactedIds.has(rid)) {
      redactedData.set(rid, data)
      unverifiedRows.push({ row, data })
      expectedPrev = stored as string; lastHash = stored as string
      continue
    }
    if (transformed.has(rid)) {
      unverifiedRows.push({ row, data })
      expectedPrev = stored as string; lastHash = stored as string
      continue
    }
    const canonical = chainedRowCanonical(row as Parameters<typeof chainedRowCanonical>[0], data)
    if (sha256Hex(canonical) !== stored) return verdict('failed', [`CHAIN BROKEN at event ${rid}: hash mismatch`])
    if (keyChange) {
      const change = data as Record<string, unknown>
      const problem = ledger.check(row, change)
      if (problem) return verdict('failed', [`KEY CHANGE INVALID at event ${rid}: ${problem}`])
      // Signed by the key it starts; endorsed, when it is, by the one it ends.
      const op = String(row.operator_id)
      if (!opts.selfCheck && !verifyEventSignature(canonical, String(row.signature), change.publicKey as string)) {
        return verdict('failed', [`SIGNATURE INVALID at event ${rid} (operator=${op})`])
      }
      const endorsement = change.endorsement as string | null
      if (endorsement !== null && !opts.selfCheck && !verifyEventSignature(
        handoffMessage(op, change.previousPublicKey as string, change.publicKey as string, (row.prev_hash ?? null) as string | null), endorsement, change.previousPublicKey as string)) {
        return verdict('failed', [`KEY CHANGE INVALID at event ${rid}: the endorsement does not verify with the previous key`])
      }
      const committed = ledger.commit(row, change, endorsement !== null)
      if (committed) return verdict('failed', [`KEY CHANGE INVALID at event ${rid}: ${committed}`])
      if (endorsement === null && change.previousPublicKey !== null) unendorsedNow.add(op); else unendorsedNow.delete(op)
    } else if (row.signature) {
      const pub = ledger.keyFor(String(row.operator_id ?? ''))
      if (!pub) noPubKey++
      // The exporter's self-check is about what it wrote, not the keys: the
      // rows were signed by this app, and a recipient checks them anyway.
      else if (!opts.selfCheck && !verifyEventSignature(canonical, String(row.signature), pub)) return verdict('failed', [`SIGNATURE INVALID at event ${rid} (operator=${String(row.operator_id)})`])
      else if (unendorsedNow.has(String(row.operator_id))) unendorsedSigned++
      if (isSourceRow && l.offset === sourceRows!.sealOffset) sourceSigner = { operatorId: String(row.operator_id ?? ''), fingerprint: pub ? keyFingerprint(pub) : null, signed: true }
    } else {
      unsigned++
      firstUnsigned ??= rid
      if (isSourceRow && l.offset === sourceRows!.sealOffset) sourceSigner = { operatorId: String(row.operator_id ?? ''), fingerprint: null, signed: false }
    }
    verifiedRows.push({ row, data })
    // The source's rows after its boundary do not move the chain: the next
    // row links to the source's last position, as the source's seal says.
    if (isSourceRow) continue
    expectedPrev = stored as string; lastHash = stored as string
  }
  // The delivered chain the manifest's chainHead describes: everything before
  // this export's seal.
  const beforeSeal = walked - (sealLine ? 1 : 0) - (redactionOffset !== null ? 1 : 0) - (approvalOffset !== null ? 1 : 0)
  /** The chain positions, without the source's rows after its boundary. */
  const positions = beforeSeal - sourceOffsets.size
  const headLast = sealLine ? hashBeforeSeal : lastHash

  const problems: string[] = []
  let failed = false, sealFailed = false, attachmentFailed = false
  const fail = (m: string): void => { failed = true; problems.push(m) }
  const cacheMismatch = loaded.readable ? ledger.mismatch(operators) : null
  if (cacheMismatch) return verdict('failed', [`KEY CHANGE INVALID: ${cacheMismatch}`])
  const keyChanges: BundleVerdict['keyChanges'] = ledger.changes.length === 0 ? undefined : {
    changes: ledger.changes, unendorsedSigned,
    lines: [...ledger.changes.map(keyChangeLine), ...(unendorsedSigned ? [`  rows signed by an unendorsed key: ${unendorsedSigned}`] : [])]
  }
  const unendorsed = ledger.changes.some((c) => !c.endorsed && c.previousFingerprint !== null)
  const sealFail = (m: string): void => { sealFailed = true; problems.push(`SEAL MISMATCH: ${m}`) }

  const chainHead = (manifest.chainHead ?? {}) as Record<string, unknown>
  if (!projection && headLast && chainHead.hash) {
    if (sha256Hex(headLast + String(beforeSeal)) !== chainHead.hash) fail('manifest.chainHead does not match the recomputed head')
  }
  if (tiers.chained !== undefined && tiers.chained !== null && tiers.chained !== walked) return verdict('failed', ['chained row count differs from manifest'])
  if (!projection && chainHead.eventCount !== undefined && chainHead.eventCount !== null && chainHead.eventCount !== beforeSeal) {
    return verdict('failed', ['CHAIN BROKEN: chain-head event count differs from delivered chain'])
  }

  // ── Logged tier ───────────────────────────────────────────────────────────
  const loggedPath = path.join(dir, 'events_logged.jsonl')
  let loggedRows: number | null = null
  const loggedList: Array<{ row: Row; data: unknown }> = []
  if (present(dir, loggedPath)) {
    loggedRows = 0
    let n = 0
    // What the caller's onLine threw: passed through as it is, not read as an
    // unreadable file (the import's refusals carry their own reason).
    let fromHook: unknown
    try {
      for (const l of lines(loggedPath)) {
        const row = parseLine('events_logged.jsonl', ++n, l.text)
        try { opts.onLine?.({ file: 'events_logged.jsonl', n, offset: l.offset, text: l.text, row, kind: 'row' }) } catch (e) { fromHook = e; throw e }
        const rid = row.id
        if (typeof rid !== 'string' || seen.has(rid)) return verdict('failed', [`missing or duplicate event identity: ${String(rid)}`])
        seen.add(rid)
        const data = parsedData(row)
        if (redactedIds.has(rid)) redactedData.set(rid, data)
        if (sourceRedactedIds.has(rid)) sourceRedactedData.set(rid, data)
        loggedList.push({ row, data })
        loggedRows++
      }
    } catch (e) {
      if (fromHook !== undefined && e === fromHook) throw e
      // No error text: a parse error quotes the line, which is the bundle's.
      if (e instanceof BundleMalformed) return verdict('failed', [`logged evidence unreadable: ${e.message}`])
      return verdict('failed', [`logged evidence unreadable (${(e as NodeJS.ErrnoException)?.code ?? 'error'})`])
    }
  }
  if ((projection || v5) && (loggedRows ?? 0) !== tiers.logged) return verdict('failed', ['logged row count differs from manifest'])

  // ── v5: the stubs against the manifest's counts and its selection ─────────
  let withheld: BundleVerdict['withheld'] = v5 ? null : undefined
  if (v5 && declaredWithheld) {
    if (!sameTally(stubTally, declaredWithheld.chained)) return verdict('failed', ['withheld counts in the manifest differ from the stubs in events.jsonl'])
    const anyWithheld = stubIds.length > 0 || Object.values(declaredWithheld.logged).some((n) => n > 0)
    if ((selection === 'filtered') !== anyWithheld) return verdict('failed', [`evidence.selection is ${selection}, but ${anyWithheld ? 'rows were' : 'no row was'} withheld`])
    const lines = [withheldLine(stubTally, declaredWithheld.logged)]
    withheld = { chained: stubTally, logged: declaredWithheld.logged, selection, stubs: stubIds.length, positions, lines }
  }
  for (const id of transformed) if (!seen.has(id)) return verdict('failed', ['transformed event identity is not delivered'])

  // ── v5: what the redaction row declares against what was delivered ────────
  let redacted: BundleVerdict['redacted']
  if (v5) {
    if (redactedIds.size !== declaredRedacted) return verdict('failed', ['redacted count in the manifest differs from the redaction row'])
    if (redaction) {
      for (const entry of redaction.replacements) {
        if (!redactedData.has(entry.event)) return verdict('failed', [`REDACTION MISMATCH: ${entry.event} is declared redacted but is not a delivered row`])
        const problem = redactionEntryProblem(redactedData.get(entry.event), entry)
        if (problem) return verdict('failed', [`REDACTION MISMATCH: ${problem}`])
      }
      redacted = { rows: redactedIds.size, policyVersion: redaction.policyVersion, line: redactedLine(redactedIds.size, redaction.policyVersion) }
    }
  }

  // ── Manifest file digests ─────────────────────────────────────────────────
  const fileEntries = Array.isArray(manifest.files) ? manifest.files as Array<Record<string, unknown>> : []
  if (projection) {
    const covered = new Set(fileEntries.filter((e) => e.sha256).map((e) => e.path))
    const required = ['events.jsonl', ...(present(dir, loggedPath) ? ['events_logged.jsonl'] : [])]
    if (required.some((p) => !covered.has(p))) return verdict('failed', ['projection event files are not covered by manifest digests'])
  }
  if (v4) {
    const paths = fileEntries.map((e) => e.path)
    if (fileEntries.some((e) => typeof e.path !== 'string' || typeof e.sha256 !== 'string' || !isInt(e.bytes)) || new Set(paths).size !== paths.length) {
      return verdict('malformed', ['v4 manifest file list is malformed (each path once, with sha256 and bytes)'])
    }
  }
  const SELF = new Set(['manifest.json', 'manifest.sha256', 'manifest.hmac'])
  /** What a bundle ships to check itself with (bundle-export.ts writeVerifierFiles). */
  const SHIPPED_VERIFIER = new Set(['redlog-verify.py', 'verify.sh', 'verify.cmd'])
  const actual = new Map<string, string>()
  const filesBad: string[] = [], filesMissing: string[] = []
  const listed = new Set<string>()
  for (const entry of fileEntries) {
    const rel = entry.path, want = entry.sha256
    if (typeof rel === 'string') listed.add(rel)
    if (typeof rel !== 'string' || !rel || !want || SELF.has(rel)) continue
    // The shipped verifier and its wrappers are not evidence, and mail filters
    // strip scripts: a copy without one verifies. A changed one fails (#370).
    if (SHIPPED_VERIFIER.has(rel) && !fs.lstatSync(path.join(dir, rel), { throwIfNoEntry: false })) continue
    const file = inBundle(dir, rel, opts)
    if (file === null || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) { filesMissing.push(rel); continue }
    const got = opts.selfCheck ? String(want) : hashFile(file).sha256
    actual.set(rel, got)
    if (got !== want) filesBad.push(rel)
  }

  // ── v5: AI transcripts only by the operator's approval (Spec 080) ─────────
  /** Approved path → the approved file, when the approval row was read. */
  const approved = new Map((approval?.files ?? []).map((f) => [f.path, f]))
  let rawTranscripts: BundleVerdict['rawTranscripts']
  if (v5) {
    let rawOk = true
    const rawFail = (m: string): void => { rawOk = false; fail(m) }
    const fractional = fractionalNumberPaths(manifestText).filter((p) => p === '/rawAgentTranscripts' || p.startsWith('/rawAgentTranscripts/'))
    if (fractional.length) rawFail(`RAW TRANSCRIPT APPROVAL MISMATCH: manifest.rawAgentTranscripts has a number that is not an integer at ${fractional[0]}`)
    const twice = duplicateJsonKeys(manifestText)
    if (twice.length) rawFail(`MANIFEST MALFORMED: the manifest has a key written twice: ${keyForMessage(twice[0])}`)
    if (approval && approvalRow) {
      const problem = rawTranscriptManifestProblem(manifest.rawAgentTranscripts, String(approvalRow.id), approval)
      if (problem) rawFail(`RAW TRANSCRIPT APPROVAL MISMATCH: ${problem}`)
      const plan = manifest.exportPlan as Record<string, unknown> | undefined
      if (!plan || typeof plan !== 'object' || plan.id !== approval.planId || plan.fingerprint !== approval.planFingerprint) {
        rawFail('RAW TRANSCRIPT APPROVAL MISMATCH: the approval names another export plan')
      }
      for (const f of approval.files) {
        const file = inBundle(dir, f.path, opts)
        if (file === null || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) { rawFail(`RAW TRANSCRIPT MISSING: ${f.path} is approved and absent`); continue }
        const got = opts.selfCheck ? { sha256: actual.get(f.path) ?? '', bytes: f.bytes } : hashFile(file)
        if (got.sha256 !== f.sha256 || got.bytes !== f.bytes) rawFail(`RAW TRANSCRIPT MISMATCH: ${f.path} differs from the digest the approval recorded`)
      }
    } else if (manifest.rawAgentTranscripts !== undefined) {
      rawFail('RAW TRANSCRIPT APPROVAL MISSING: the manifest lists AI transcripts and the bundle carries no approval row for this export')
    }
    const carried = new Set([...listed].filter((p) => p.startsWith('agent-transcripts/')))
    const transcriptDir = path.join(dir, 'agent-transcripts')
    if (linkFree(dir, transcriptDir) && fs.statSync(transcriptDir, { throwIfNoEntry: false })?.isDirectory()) for (const name of fs.readdirSync(transcriptDir)) carried.add(`agent-transcripts/${name}`)
    for (const rel of [...carried].sort(compareCodeUnits)) {
      if (!approved.has(rel)) rawFail(`RAW TRANSCRIPT NOT APPROVED: ${rel} is in the bundle and no approval of this export names it`)
    }
    if (approval && approvalRow && rawOk) {
      rawTranscripts = { approvalId: String(approvalRow.id), operatorId: String(approvalRow.operator_id), files: approval.files.length, policyVersion: approval.policyVersion,
        line: rawTranscriptLine(approval.files.length, String(approvalRow.id), approvalRow.operator_id, approval.policyVersion) }
    }
  }

  // ── Seal ──────────────────────────────────────────────────────────────────
  let sealState: BundleVerdict['seal'] = 'not-sealed'
  let sealOk = false
  if (v4 && sealId) {
    if (!sealLine) sealFail(`the manifest names seal ${sealId}, but the last row of events.jsonl is not it`)
    else {
      const d = parsedData(sealLine.row) as Record<string, unknown>
      const unknown = Object.keys(d).filter((k) => !SEAL_DATA_KEYS.has(k))
      const ev = (d.events && typeof d.events === 'object' && !Array.isArray(d.events) ? d.events : {}) as Record<string, unknown>
      const unknownEv = Object.keys(ev).filter((k) => !SEAL_EVENTS_KEYS.has(k))
      // `delivery` (Spec 077 FR-113) is the optional record of what the export
      // delivered. This verifier reads version 1 of it and no other.
      const delivery = d.delivery
      const deliveryObject = delivery !== null && typeof delivery === 'object' && !Array.isArray(delivery) ? delivery as Record<string, unknown> : null
      const deliveryUnsupported = 'delivery' in d && (deliveryObject === null || deliveryObject.v !== 1)
      if (d.sealVersion !== SEAL_VERSION || unknown.length || unknownEv.length || deliveryUnsupported) {
        const extra = [...unknown, ...unknownEv, ...(deliveryUnsupported ? ['delivery.v'] : [])]
        return verdict('malformed', [`UNSUPPORTED: seal version ${String(d.sealVersion)}${extra.length ? ` with field(s) ${extra.join(', ')}` : ''} is not one this verifier understands; the seal was not checked`])
      }
      if (transformed.has(String(sealLine.row.id))) sealFail('the seal row is declared transformed')
      if (d.bundleVersion !== version) sealFail('bundle version differs from the sealed one')
      if (deliveryObject && (deliveryObject.exportId !== d.exportId || deliveryObject.format !== 'bundle')) sealFail('the delivery record names another export')
      // FR-042 item 4: a v5 seal commits to what was withheld, through its
      // delivery record: the counts of both tiers and the stub ids' digest.
      if (v5 && declaredWithheld) {
        const result = deliveryObject?.result as Record<string, unknown> | undefined
        const sealedWithheld = result && typeof result === 'object' ? result.withheld as Record<string, unknown> | undefined : undefined
        const sealedChained = readTally(sealedWithheld?.chained), sealedLogged = readTally(sealedWithheld?.logged)
        if (!deliveryObject) sealFail('a v5 seal carries no delivery record, so it does not commit to what was withheld')
        else if (!sealedChained || !sealedLogged || !sameTally(sealedChained, stubTally) || !sameTally(sealedLogged, declaredWithheld.logged)) sealFail('the withheld counts differ from the ones the export sealed')
        else if (result?.stubIdsSha256 !== idListDigest(stubIds)) sealFail('the stubs differ from the ones the export sealed')
        if (withheld && selection === 'filtered') {
          const basis = deliveryObject?.basis as Record<string, unknown> | undefined
          withheld.lines.push(filteredLine(stubIds.length, positions, basis?.policyVersion, basis?.scopeVersion))
        }
      }
      if (d.manifestSha256 !== sealedManifestDigest(manifest)) sealFail('manifest differs from the one the export sealed')
      const prefix = hashFile(eventsPath, sealLine.offset)
      if (ev.count !== beforeSeal || ev.bytes !== sealLine.offset || ev.sha256 !== prefix.sha256 || (ev.headHash ?? null) !== (headLast ?? null)) {
        sealFail('events.jsonl rows before the seal differ from the ones it sealed')
      }
      sealOk = !sealFailed
    }
    sealState = sealOk ? 'sealed' : 'mismatch'
  }

  // ── Authentication ────────────────────────────────────────────────────────
  const signingInUse = anySignature || [...operators.values()].some((keys) => keys.length > 0)
  const auth = authenticationVerdict({ signingInUse, unsigned, noPubKey, hashOnly: opts.hashOnly })
  if (auth.state === 'failed') for (const r of auth.reasons) fail(`AUTHENTICATION FAILED: ${r}${firstUnsigned && r.includes('no signature') ? `; first: ${firstUnsigned}` : ''}`)
  if (sealState === 'not-sealed') {
    // Every bundle of version 4 or later is written with a seal, so one
    // without it has lost it. Earlier versions could not have one.
    if (v4) sealFail(`a version ${version} bundle carries no export seal`)
    else if (opts.requireSeal) sealFail('the bundle is not sealed and --require-seal was given')
  }

  // ── Logged-tier digest ────────────────────────────────────────────────────
  const declaredDigest = tiers.loggedDigest as { count?: unknown; sha256?: unknown } | undefined
  // v5: the digest covers exactly the delivered logged rows (FR-042 item 5),
  // so a count that differs is a failure, not a narrower export.
  if (v5 && declaredDigest && declaredDigest.count !== (loggedRows ?? 0)) fail('logged tier differs from its recorded digest')
  if (declaredDigest && isInt(declaredDigest.count) && typeof declaredDigest.sha256 === 'string' && loggedRows !== null && !opts.selfCheck
    && loggedRows === declaredDigest.count && !loggedList.some(({ row }) => transformed.has(String(row.id)))) {
    const h = crypto.createHash('sha256')
    for (const { row } of loggedList) { h.update(canonicalStringify(row)); h.update('\n') }
    if (h.digest('hex') !== declaredDigest.sha256) fail('logged tier differs from its recorded digest')
  }

  // ── v6: the source section, checked with the source's key ────────────────
  let sourceReport: BundleVerdict['source']
  let sourceOk = true
  if (source && sourceRows) {
    const checked = sourceSectionProblem({
      dir, source, rows: sourceRows, eventsPath, positionIds: sourcePositionIds, head: sourceHead, stubTally: sourceStubTally, stubIds: sourceStubIds,
      redactedIds: sourceRedactedIds, redactedData: sourceRedactedData, outerRedacted: redactedIds, loggedRows: loggedRows ?? 0, loggedPath,
      outerWithheld: declaredWithheld, outerTiers: tiers,
    })
    if (typeof checked === 'string') { sourceOk = false; fail(checked) }
    else {
      const report: SourceSectionReport = {
        signer: sourceSigner ?? { operatorId: '', fingerprint: null, signed: false }, exportId: source.exportId, positions: source.lines - sourceRows.offsets.length,
        stubs: sourceStubIds.length, redactedRows: sourceRedactedIds.size, policyVersion: sourceRows.redaction?.policyVersion ?? null,
        logged: checked.logged, loggedCarried: checked.loggedCarried, remasked: checked.remasked,
      }
      sourceReport = { ...report, lines: sourceLines(report) }
    }
  }

  // ── Attachments against the digests their events recorded ────────────────
  const refsByPath = new Map<string, Array<AttachmentRef & { verified: boolean }>>()
  /** `bySeal`: what vouches for these rows when they are not verified one by
   *  one: this export's seal, or (v6) the source section's checks. */
  const addRefs = (rows: Array<{ row: Row; data: unknown }>, verified: boolean, bySeal = sealOk): void => {
    for (const { row, data } of rows) {
      if (!data || typeof data !== 'object' || Array.isArray(data)) continue
      for (const ref of attachmentRefs(String(row.agent_type ?? ''), data as Record<string, unknown>)) {
        const list = refsByPath.get(ref.path) ?? []
        list.push({ ...ref, verified: verified || bySeal })
        refsByPath.set(ref.path, list)
      }
    }
  }
  addRefs(verifiedRows, true)
  addRefs(unverifiedRows, false)
  // v6: the source's redacted rows and its logged rows are vouched for by the
  // source's seal alone, never by this export's.
  addRefs(sourceVouched, false, sourceOk)
  addRefs(loggedList, false, source ? sourceOk : sealOk)
  const declaredOmissions = new Map<string, string>()
  if (v4) for (const o of manifest.omittedAttachments as Array<{ path: string; reason: string }>) declaredOmissions.set(o.path, o.reason)
  const fileMismatchPaths = new Set<string>()
  for (const [rel, refs] of [...refsByPath].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const file = path.join(dir, rel)
    if (!present(dir, file) || !fs.statSync(file).isFile()) {
      const reason = declaredOmissions.get(rel)
      if (reason !== undefined) attachments.omittedDeclared.push({ path: rel, reason })
      else {
        attachments.missingUndeclared.push(rel)
        // Listed by the manifest and gone is removal after export in any
        // version. Unlisted and undeclared is only knowable from v4, which
        // declares every omission; before that it was never written down.
        if (listed.has(rel) || v4) {
          attachmentFailed = true
          problems.push(`ATTACHMENT MISSING: ${rel} is referenced by an event and absent${listed.has(rel) ? ' although the manifest lists it' : ', and the export did not declare leaving it out'}`)
        }
        if (listed.has(rel)) fileMismatchPaths.add(rel)
      }
      continue
    }
    // Spec 080: an approved transcript is the masked prefix, not the saved
    // bytes its snapshot rows describe. It is bound when one of those rows
    // recorded the prefix the approval says it was made from.
    const approvedFile = v5 ? approved.get(rel) : undefined
    if (approvedFile) {
      const source = refs.filter((r) => r.bytes === approvedFile.sourceBytes && r.sha256 === approvedFile.sourceSha256)
      if (source.length === 0) {
        fail(`RAW TRANSCRIPT UNBOUND: ${rel} was made from a prefix no snapshot row in this bundle recorded`)
        fileMismatchPaths.add(rel)
      } else if (source.some((r) => r.verified)) attachments.bound.push(rel)
      else attachments.boundUnverifiedRow.push(rel)
      continue
    }
    let ok = true
    for (const ref of refs) {
      let got: string
      if (ref.prefix) {
        const h = hashFile(file, ref.bytes ?? 0)
        got = h.bytes === ref.bytes ? h.sha256 : ''
      } else got = actual.get(rel) ?? hashFile(file).sha256
      if (got !== ref.sha256) ok = false
    }
    if (!ok) { attachments.mismatched.push(rel); fileMismatchPaths.add(rel) }
    else if (refs.some((r) => r.verified)) attachments.bound.push(rel)
    else attachments.boundUnverifiedRow.push(rel)
  }
  for (const rel of [...listed].sort()) {
    if (ATTACHMENT_DIRS.some((d) => rel.startsWith(d)) && !refsByPath.has(rel)) attachments.unbound.push(rel)
  }
  for (const rel of [...approved.keys()].sort(compareCodeUnits)) {
    if (!refsByPath.has(rel)) fail(`RAW TRANSCRIPT UNBOUND: ${rel} was made from a prefix no snapshot row in this bundle recorded`)
  }
  for (const d of ATTACHMENT_DIRS) {
    const abs = path.join(dir, d)
    if (!present(dir, abs)) continue
    for (const name of fs.readdirSync(abs).sort()) {
      const rel = d + name
      if (!listed.has(rel) && !refsByPath.has(rel)) attachments.unlisted.push(rel)
    }
  }
  // A bundle is files. A symbolic link inside it makes a check read a file
  // the bundle does not hold; it is refused wherever it is.
  for (const rel of bundleLinks(dir)) fail(`BUNDLE LINK: ${rel} is a symbolic link`)
  for (const rel of attachments.mismatched) problems.push(`ATTACHMENT MISMATCH: ${rel} differs from the sha256 its event recorded`)
  if (attachments.mismatched.length) attachmentFailed = true
  for (const rel of [...filesBad, ...filesMissing]) {
    if (fileMismatchPaths.has(rel)) continue
    fail(`manifest file ${filesMissing.includes(rel) ? 'missing' : 'sha256 differs'}: ${rel}`)
  }

  const category: VerifyCategory = failed ? 'failed' : attachmentFailed ? 'attachmentMismatch' : sealFailed ? 'sealMismatch'
    : auth.state !== 'verified' && !opts.hashOnly ? 'notAuthenticated'
      : unendorsed && !opts.hashOnly ? 'keyChangeUnendorsed' : 'verified'
  if (category === 'keyChangeUnendorsed') {
    for (const c of ledger.changes) if (!c.endorsed && c.previousFingerprint !== null) problems.push(`KEY CHANGE NOT ENDORSED: operator ${c.operatorId} changed key at ${new Date(c.at).toISOString()} to sha256:${c.fingerprint}; not endorsed by the previous key`)
  }
  const asProvenance = (list: Array<{ row: Row; data: unknown }>, tier: 'chained' | 'logged', hashChecked: boolean) =>
    list.map(({ row, data }) => ({ tier, hashChecked, sessionId: row.session_id, agentType: row.agent_type, data }))
  const provenance = receiverProvenance([
    ...asProvenance(verifiedRows, 'chained', true), ...asProvenance(unverifiedRows, 'chained', false), ...asProvenance(sourceVouched, 'chained', false),
    ...asProvenance(loggedList, 'logged', false)
  ])
  return { ...verdict(category, problems, sealState, provenance, withheld, redacted), ...(keyChanges ? { keyChanges } : {}), ...(rawTranscripts ? { rawTranscripts } : {}),
    ...(sourceReport ? { source: sourceReport } : {}) }
}

/** The keys operators.json lists, by operator, for a bundle view's banner
 *  (C3.2(a) B2c): null when the file is unreadable or malformed. */
export function bundleOperatorKeys(dir: string): Map<string, SignerKey[]> | null {
  const loaded = loadOperators(dir)
  return 'error' in loaded || !loaded.readable ? null : loaded.keys
}

/** Each operator's keys as operators.json lists them (Spec 073 FR-039):
 *  `signerKeys` when the bundle has it, else `signerPubKey` for every row,
 *  which is every bundle from before key history. Empty for an operator with
 *  no key. A malformed `signerKeys` fails the bundle, as in
 *  tools/redlog-verify.py; an unreadable file leaves nothing to check
 *  signatures against, as before. */
function loadOperators(dir: string): { keys: Map<string, SignerKey[]>; readable: boolean } | { error: string } {
  const out = new Map<string, SignerKey[]>()
  let rows: Array<Record<string, unknown>>
  let text: string
  try {
    const operatorsPath = path.join(dir, 'operators.json')
    if (!linkFree(dir, operatorsPath)) return { keys: out, readable: false }
    text = fs.readFileSync(operatorsPath, 'utf8')
    rows = JSON.parse(text) as Array<Record<string, unknown>>
    if (!Array.isArray(rows)) return { keys: out, readable: false }
  } catch { return { keys: out, readable: false } /* no operators: nothing to check signatures against */ }
  for (const r of rows) {
    if (!r || typeof r !== 'object' || !('id' in r)) continue
    if ('signerKeys' in r) {
      const keys = parseSignerKeys(r.signerKeys)
      if (!Array.isArray(keys)) return { error: keys.error }
      if (!strictIntegerBounds(text)) return { error: 'signerKeys entry is malformed' }
      out.set(String(r.id), keys)
    } else {
      out.set(String(r.id), typeof r.signerPubKey === 'string' && r.signerPubKey ? [{ publicKey: r.signerPubKey, validFrom: null, validUntil: null }] : [])
    }
  }
  return { keys: out, readable: true }
}

/** Every symbolic link under `dir`, bundle-relative, links not followed: a
 *  linked directory is reported and not descended into. */
function bundleLinks(dir: string, sub = ''): string[] {
  const out: string[] = []
  let names: string[]
  try { names = fs.readdirSync(path.join(dir, sub)) } catch { return out }
  for (const name of names.sort(compareCodeUnits)) {
    const rel = sub ? `${sub}/${name}` : name
    const st = fs.lstatSync(path.join(dir, rel), { throwIfNoEntry: false })
    if (!st) continue
    if (st.isSymbolicLink()) out.push(rel)
    else if (st.isDirectory()) out.push(...bundleLinks(dir, rel))
  }
  return out
}

// ── v6: the source section (B2d-4) ───────────────────────────────────────────
// specs/077-personal-content-and-delivery/reexport-nested-source.md. A re-export
// carries its source's export as its first `lines` lines of events.jsonl, the
// source's manifest as source/manifest.json and the source's logged rows as the
// source wrote them. What only the source's seal vouches for is checked here,
// with the source's key. tools/redlog-verify.py holds the same rules in the same
// order; every problem is a failure (exit 1) except the UNSUPPORTED ones (exit 2).

const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)

interface SourceManifest { lines: number; manifest: Row; exportId: string }
/** The source's rows after its boundary: their offsets, its seal's and its redaction record. */
interface SourceRows { offsets: number[]; sealOffset: number; sealData: Row; redaction: RedactionRecord | null }

/** The declaration and the source's manifest, or why not: a string is
 *  UNSUPPORTED (exit 2); `failed` is a failure. */
function readSourceSection(dir: string, manifest: Row): string | { failed: string } | SourceManifest {
  const decl = manifest.source
  const chained = isObj(manifest.tiers) ? manifest.tiers.chained : undefined
  if (!isObj(decl) || Object.keys(decl).sort().join() !== 'lines,manifest' || decl.manifest !== SOURCE_MANIFEST_PATH
    || !isInt(decl.lines) || decl.lines < 1 || !isInt(chained) || decl.lines >= chained) return 'the manifest\'s source section is not one this verifier understands'
  // The file is one the re-export lists: its digest is checked before it is read.
  const file = path.join(dir, 'source', 'manifest.json')
  const listed = (Array.isArray(manifest.files) ? manifest.files : []).find((f) => isObj(f) && f.path === SOURCE_MANIFEST_PATH) as Row | undefined
  if (!listed) return { failed: `SOURCE MISMATCH: the manifest does not list ${SOURCE_MANIFEST_PATH}` }
  if (!present(dir, file)) return { failed: `SOURCE MISMATCH: ${SOURCE_MANIFEST_PATH} is missing` }
  const got = hashFile(file)
  if (got.sha256 !== listed.sha256 || got.bytes !== listed.bytes) return { failed: `SOURCE MISMATCH: ${SOURCE_MANIFEST_PATH} differs from the digest the manifest lists` }
  let text: string, m: unknown
  try { text = strictUtf8(fs.readFileSync(file)); m = JSON.parse(text) } catch { return { failed: `SOURCE MANIFEST MALFORMED: ${SOURCE_MANIFEST_PATH} is not UTF-8 JSON` } }
  if (!isObj(m)) return { failed: `SOURCE MANIFEST MALFORMED: ${SOURCE_MANIFEST_PATH} is not an object` }
  const twice = duplicateJsonKeys(text)
  if (twice.length) return { failed: `SOURCE MANIFEST MALFORMED: ${SOURCE_MANIFEST_PATH} has a key written twice: ${keyForMessage(twice[0])}` }
  if (m.bundleVersion !== 5) return 'the source manifest is not a version 5 bundle\'s'
  const unknown = Object.keys(m).filter((k) => !V5_MANIFEST_KEYS.has(k)).sort(compareCodeUnits)
  if (unknown.length) return `the source manifest has field(s) this verifier does not understand: ${unknown.join(', ')}`
  const seal = m.seal
  if (!isObj(seal) || typeof seal.exportId !== 'string' || !seal.exportId) return 'the source manifest has no valid seal block'
  return { lines: decl.lines, manifest: m, exportId: seal.exportId }
}

/** The source's seal at line `lines`, and before it its redaction row and its
 *  approval when they are its export's. A string is the problem: UNSUPPORTED
 *  ones say so first. */
function locateSourceRows(source: SourceManifest, tail: Array<{ offset: number; text: string; n: number }>,
  ownRow: (line: { text: string; n: number }, subtype: string) => { row: Row; data: Row } | null): string | SourceRows {
  const at = (n: number) => tail.find((l) => l.n === n)
  const sealLine = at(source.lines)
  const sealFound = sealLine ? ownRow(sealLine, SEAL_SUBTYPE) : null
  if (!sealLine || !sealFound) return `SOURCE MISMATCH: line ${source.lines} of events.jsonl is not the source's seal`
  const d = sealFound.data
  // The source's rows after its boundary are its seal's operator's, signed as
  // the seal is: another key's row there is not the source's.
  const own = (line: { text: string; n: number } | undefined, subtype: string): Row | null | 'other' => {
    const found = line ? ownRow(line, subtype) : null
    if (!found) return null
    return found.row.operator_id === sealFound.row.operator_id && !found.row.signature === !sealFound.row.signature ? found.data : 'other'
  }
  const ev = isObj(d.events) ? d.events : {}
  const unknown = Object.keys(d).filter((k) => !SEAL_DATA_KEYS.has(k))
  const unknownEv = Object.keys(ev).filter((k) => !SEAL_EVENTS_KEYS.has(k))
  const deliveryUnsupported = 'delivery' in d && (!isObj(d.delivery) || d.delivery.v !== 1)
  if (d.sealVersion !== SEAL_VERSION || unknown.length || unknownEv.length || deliveryUnsupported) {
    return `UNSUPPORTED: the source's seal version ${String(d.sealVersion)} is not one this verifier understands; nothing was verified`
  }
  const offsets = [sealLine.offset]
  let redaction: RedactionRecord | null = null
  const redLine = at(source.lines - 1)
  const red = own(redLine, REDACTION_SUBTYPE)
  if (red === 'other') return 'SOURCE MISMATCH: the source\'s redaction row is not by the operator who sealed the source'
  if (red && redLine) {
    const read = readRedactionRecord(red)
    if (typeof read === 'string') return read.includes('does not understand') ? `UNSUPPORTED: the source's ${read}; nothing was verified` : `SOURCE REDACTION MALFORMED: ${read}`
    redaction = read
    offsets.push(redLine.offset)
  }
  const approvalLine = at(source.lines - 1 - (redaction ? 1 : 0))
  const approval = own(approvalLine, RAW_TRANSCRIPT_APPROVAL_SUBTYPE)
  if (approval === 'other') return 'SOURCE MISMATCH: the source\'s approval row is not by the operator who sealed the source'
  // The source's manifest names its approval, when it has one.
  const raw = source.manifest.rawAgentTranscripts
  const approvalId = isObj(raw) && typeof raw.approvalId === 'string' ? raw.approvalId : null
  const approvalRowId = approval && approvalLine ? String(JSON.parse(approvalLine.text).id ?? '') : null
  if (approvalRowId !== approvalId) return 'SOURCE MISMATCH: the source\'s approval row differs from the one its manifest names'
  if (approval && approvalLine) offsets.push(approvalLine.offset)
  return { offsets, sealOffset: sealLine.offset, sealData: d, redaction }
}

/** Everything the source's seal vouches for, against what the bundle carries:
 *  the first problem, or what the verifiers print. */
function sourceSectionProblem(a: {
  dir: string; source: SourceManifest; rows: SourceRows; eventsPath: string; positionIds: Set<string>; head: string | null
  stubTally: WithheldTally; stubIds: string[]; redactedIds: Set<string>; redactedData: Map<string, unknown>; outerRedacted: Set<string>
  loggedRows: number; loggedPath: string; outerWithheld: { chained: WithheldTally; logged: WithheldTally } | null; outerTiers: Row
}): string | { logged: number; loggedCarried: boolean; remasked: number } {
  const { source, rows } = a
  const d = rows.sealData
  const ev = isObj(d.events) ? d.events : {}
  const m = source.manifest
  const n = source.lines - rows.offsets.length
  if (d.bundleVersion !== 5) return 'SOURCE SEAL MISMATCH: the source\'s seal names another bundle version'
  if (d.manifestSha256 !== sealedManifestDigest(m)) return `SOURCE SEAL MISMATCH: ${SOURCE_MANIFEST_PATH} differs from the manifest the source sealed`
  if (ev.count !== n || (ev.headHash ?? null) !== a.head) return 'SOURCE SEAL MISMATCH: the source\'s chain positions differ from the ones its seal names'
  // The re-export may change a source row (declared in its own redaction row)
  // only where every row has its own hash and signature: a source with no
  // redaction row. Otherwise the bytes are the ones the source sealed.
  let remasked = 0
  for (const id of a.outerRedacted) {
    if (!a.positionIds.has(id)) return `SOURCE MISMATCH: the re-export's redaction row names ${id}, which is not one of the source's chain positions`
    remasked++
  }
  if (remasked && rows.redaction) return 'SOURCE MISMATCH: the re-export changed rows of a source that redacted rows, which only the source\'s seal vouches for'
  if (!remasked) {
    const prefix = hashFile(a.eventsPath, rows.sealOffset)
    if (ev.bytes !== rows.sealOffset || ev.sha256 !== prefix.sha256) return 'SOURCE SEAL MISMATCH: events.jsonl lines before the source\'s seal differ from the ones it sealed'
  }
  const del = isObj(d.delivery) ? d.delivery : null
  if (!del || del.exportId !== d.exportId || del.format !== 'bundle') return 'SOURCE SEAL MISMATCH: the source\'s seal carries no delivery record of its own export'
  const result = isObj(del.result) ? del.result : null
  const sealedW = result && isObj(result.withheld) ? result.withheld : null
  const mw = isObj(m.withheld) ? m.withheld : null
  const sc = readTally(sealedW?.chained), sl = readTally(sealedW?.logged), mc = readTally(mw?.chained), ml = readTally(mw?.logged)
  if (!sc || !sl || !mc || !ml || !sameTally(sc, a.stubTally) || !sameTally(mc, a.stubTally) || !sameTally(sl, ml)) return 'SOURCE SEAL MISMATCH: the withheld counts differ from the ones the source sealed'
  if (result?.stubIdsSha256 !== idListDigest(a.stubIds)) return 'SOURCE SEAL MISMATCH: the stubs differ from the ones the source sealed'
  const tiers = isObj(m.tiers) ? m.tiers : {}
  if (tiers.chained !== source.lines) return 'SOURCE MISMATCH: the source manifest counts another number of chained rows'
  const head = isObj(m.chainHead) ? m.chainHead : null
  if (head && ((a.head !== null && head.hash !== sha256Hex(a.head + String(n))) || head.eventCount !== n)) return 'SOURCE MISMATCH: the source manifest\'s chain head differs from the source\'s positions'
  if (!isObj(m.redacted) || m.redacted.rows !== a.redactedIds.size) return 'SOURCE MISMATCH: the source manifest\'s redacted count differs from the source\'s redaction row'
  for (const entry of rows.redaction?.replacements ?? []) {
    if (!a.redactedData.has(entry.event)) return `SOURCE REDACTION MISMATCH: ${entry.event} is declared redacted but is not a delivered row`
    const problem = redactionEntryProblem(a.redactedData.get(entry.event), entry)
    if (problem) return `SOURCE REDACTION MISMATCH: ${problem}`
  }
  // The keys: the source's operators.json, which its manifest lists, and every
  // operator of it unchanged in this bundle's operators.json, which the walk used.
  const opsProblem = sourceOperatorsProblem(a.dir, m)
  if (opsProblem) return opsProblem
  // The logged rows: the source's file byte for byte, or none, withheld by the re-exporter.
  if (a.outerTiers.loggedDigest !== undefined) return 'SOURCE MISMATCH: the re-export declares a logged digest of its own; only the source\'s manifest vouches for the logged rows'
  const srcLogged = tiers.logged
  if (!isInt(srcLogged) || srcLogged < 0 || !a.outerWithheld) return 'SOURCE MISMATCH: the source manifest has no logged count'
  let carried: boolean
  if (a.loggedRows > 0) {
    const entry = (Array.isArray(m.files) ? m.files : []).find((f) => isObj(f) && f.path === 'events_logged.jsonl') as Row | undefined
    const got = hashFile(a.loggedPath)
    if (!entry || entry.sha256 !== got.sha256 || entry.bytes !== got.bytes || a.loggedRows !== srcLogged) return 'SOURCE MISMATCH: events_logged.jsonl differs from the logged rows the source sealed'
    if (!sameTally(a.outerWithheld.logged, ml)) return 'SOURCE MISMATCH: the re-export\'s withheld logged counts differ from the source\'s'
    carried = true
  } else {
    if (!sameTally(a.outerWithheld.logged, { ...ml, operatorExcluded: ml.operatorExcluded + srcLogged })) return 'SOURCE MISMATCH: the re-export\'s withheld logged counts differ from the source\'s'
    carried = srcLogged === 0
  }
  return { logged: srcLogged, loggedCarried: carried, remasked }
}

const strictUtf8 = (b: Buffer): string => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b)

/** source/operators.json against the source manifest's operators.json entry,
 *  and each of its operators in this bundle's operators.json as it is there. */
function sourceOperatorsProblem(dir: string, m: Row): string | null {
  const listed = (Array.isArray(m.files) ? m.files : []).find((f) => isObj(f) && f.path === 'operators.json') as Row | undefined
  const file = path.join(dir, 'source', 'operators.json')
  if (!listed || !present(dir, file)) return `SOURCE MISMATCH: ${SOURCE_OPERATORS_PATH} is missing, or the source manifest lists no operators.json`
  const got = hashFile(file)
  if (got.sha256 !== listed.sha256 || got.bytes !== listed.bytes) return `SOURCE MISMATCH: ${SOURCE_OPERATORS_PATH} differs from the operators.json the source sealed`
  let source: unknown, outer: unknown
  try {
    source = JSON.parse(strictUtf8(fs.readFileSync(file)))
    outer = JSON.parse(strictUtf8(fs.readFileSync(path.join(dir, 'operators.json'))))
  } catch { return 'SOURCE MISMATCH: the operators the source section is checked with cannot be read' }
  if (!Array.isArray(source) || !Array.isArray(outer)) return 'SOURCE MISMATCH: the operators the source section is checked with cannot be read'
  for (const op of source) {
    const here = isObj(op) ? outer.find((o) => isObj(o) && o.id === op.id) : undefined
    if (!isObj(op) || !here || canonicalStringify(here) !== canonicalStringify(op)) {
      return `SOURCE MISMATCH: operators.json does not list the source's operator ${isObj(op) ? String(op.id) : '?'} as the source did`
    }
  }
  return null
}
