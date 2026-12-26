// The files an evidence bundle would carry, one row each (#222).
//
// The export preview used to give counts only — N attachments, M unattributed —
// so an operator could not see which cast or screenshot was about to leave,
// or drop the one that held a different client's session. A terminal
// recording spans every command typed in it, across whatever targets the
// operator moved between, and RedLog does not trim it: event filters and scope
// masking do not make a cast scope-clean. So each attachment is listed with
// the targets it is tied to, and the operator can leave any of them out.
//
// The bundle-relative path is the attachment's id. Excluding one is part of
// the export request, so the plan fingerprint covers it and the executed
// bundle matches the approved preview.

import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import type { RedLogEvent } from './db/event-types'
import type { ScopeForSanitize } from './scope-sanitize'
import { isAutomaticShotFile, type DeliveryRow } from './delivery/state'
import { BODY_REF_FIELDS } from './http-body-store'
import { compareCodeUnits } from './code-unit-order'
import { isPersonalDomain } from './scope-evaluator'
import { kindOf } from './kinds/registry'
import { isBuiltinTerminalRecording } from './ingest/builtin-terminal'

export type ExportAttachmentKind = 'screenshot' | 'cast' | 'httpBody' | 'artifact'

export type ExportAttachmentStatus =
  /** will be copied into the bundle */
  | 'included'
  /** the operator left it out */
  | 'excluded-by-operator'
  | 'excluded-by-policy'
  /** an event refers to it and the file is gone */
  | 'missing'
  /** a recording that holds a do-not-export command (Spec 077 FR-046) */
  | 'contains-withheld'

export type ExportAttachmentAttribution =
  /** tied to exactly one target */
  | 'target'
  /** tied to more than one — a cast that moved between hosts */
  | 'cross-target'
  /** no event ties it to any target */
  | 'unattributed'

export interface ExportAttachment {
  /** bundle-relative path, e.g. `casts/term-1.cast`; also the attachment's id */
  id: string
  kind: ExportAttachmentKind
  bytes: number | null
  targets: string[]
  attribution: ExportAttachmentAttribution
  status: ExportAttachmentStatus
  /** Content cannot be automatically masked for delivery. */
  unredactable?: true
  /** terminal or session the file came from, when an event says so */
  source?: string
  /** A cast is append-only and a live terminal keeps writing to it. The
   *  preview fixes how much of it is being approved: the bytes up to its last
   *  complete line. `bytes` is this value too. The digest covers that prefix
   *  and the bundle copies exactly that prefix, so output written after the
   *  preview neither blocks the export nor leaves with it unseen. */
  frozenBytes?: number
  /** How many do-not-export commands this recording holds. Present only when
   *  it is greater than zero, so a project with nothing marked lists exactly
   *  the rows it listed before. */
  withheldRows?: number
}

/** Length of the longest prefix of `file` (at most `size` bytes) that ends on a
 *  newline. A file with no newline at all is not a cast being appended to, so
 *  it is frozen whole, as before. Reads backwards from `size`, so a large cast
 *  costs one small read, not a scan. */
export function completeLinePrefix(file: string, size: number): number {
  if (size <= 0) return 0
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(Math.min(64 * 1024, size))
    let end = size
    while (end > 0) {
      const start = Math.max(0, end - buf.length)
      const n = fs.readSync(fd, buf, 0, end - start, start)
      const at = buf.subarray(0, n).lastIndexOf(0x0a)
      if (at >= 0) return start + at + 1
      end = start
    }
    return size
  } finally { fs.closeSync(fd) }
}

/** Carry the approved preview's frozen sizes onto a fresh listing, so the
 *  digest is recomputed over the same prefixes the operator was shown. */
export function withFrozenSizes(current: readonly ExportAttachment[], approved: readonly ExportAttachment[]): ExportAttachment[] {
  const frozen = new Map(approved.filter((a) => a.frozenBytes !== undefined).map((a) => [a.id, a.frozenBytes as number]))
  return current.map((a) => {
    const { frozenBytes: _drop, ...rest } = a
    void _drop
    return frozen.has(a.id) ? { ...rest, frozenBytes: frozen.get(a.id) as number } : rest
  })
}

/** Freeze the included files, not just their count/size. An equal-size edit
 * or a same-count replacement must invalidate the operator's preview. A file
 * with a frozen size is hashed over that prefix only, and a file now shorter
 * than its prefix hashes differently, so a rewritten cast still refuses. */
export function exportAttachmentDigest(projectDir: string, attachments: readonly ExportAttachment[]): string {
  const digest = crypto.createHash('sha256')
  const buffer = Buffer.allocUnsafe(64 * 1024)
  for (const attachment of [...attachments].filter(item => item.status === 'included').sort((a, b) => compareCodeUnits(a.id, b.id))) {
    const fd = fs.openSync(path.join(projectDir, attachment.id), 'r')
    const hash = crypto.createHash('sha256')
    let total = 0
    try {
      let bytes: number
      const cap = attachment.frozenBytes ?? Infinity
      while (total < cap && (bytes = fs.readSync(fd, buffer, 0, Math.min(buffer.length, cap - total), null)) > 0) {
        hash.update(buffer.subarray(0, bytes)); total += bytes
      }
    } finally { fs.closeSync(fd) }
    digest.update(JSON.stringify([attachment.id, hash.digest('hex'), total]))
  }
  return digest.digest('hex')
}

const ID_RE = /^(screenshots|casts|http-bodies|artifacts)\/[^/\\]+$/


/** Whether `id` names an attachment path a request may exclude. */
export function isAttachmentId(id: unknown): id is string {
  return typeof id === 'string' && ID_RE.test(id) && !id.includes('..')
}

/** The bundle path of the file an operator-added artifact event (#221)
 *  copied into the project, or null for any other event. */
export function storedArtifactOf(event: RedLogEvent): string | null {
  if (event.agentType !== 'file_transfer' || event.data.subtype !== 'artifact_added') return null
  const stored = event.data.stored
  return isAttachmentId(stored) && stored.startsWith('artifacts/') ? stored : null
}

function attribution(targets: Set<string>): ExportAttachmentAttribution {
  return targets.size === 0 ? 'unattributed' : targets.size === 1 ? 'target' : 'cross-target'
}

function sizeOf(p: string): number | null {
  try { const s = fs.statSync(p); return s.isFile() ? s.size : null } catch { return null }
}

/** Why a file follows a withheld row out of the export. `do-not-export` is the
 *  v4 manifest's label for the operator's own exclusion. */
export type WithheldReason = 'do-not-export' | 'out-of-scope' | 'unanswered' | 'cleared' | 'personal-domain'

/** `deliver`'s verdict on one row: why it is withheld, or null when it is
 *  delivered. Built once from the request's `deliveryContext`. */
export type DeliveryVerdict = (row: DeliveryRow) => WithheldReason | null

/** The order a screenshot file's reason is taken in when two rows naming it
 *  disagree; `personal-domain` loses to all four. */
function reasonRank(reason: WithheldReason): number {
  return ['do-not-export', 'cleared', 'out-of-scope', 'unanswered', 'personal-domain'].indexOf(reason)
}

/** A row the export leaves out, and why. */
export interface WithheldRow {
  id: string
  agentType: string
  data: Record<string, unknown>
  reason: WithheldReason
}

/** What the withheld rows take with them: the screenshots they name, and the
 *  recordings a do-not-export command was typed into. */
export interface WithheldAttachments {
  /** Screenshot file name → why its row was withheld. */
  screenshots: Map<string, WithheldReason>
  /** Recording name → how many do-not-export commands it holds. A command on a
   *  personal domain is left out as a row and does not appear here: the
   *  recording it was typed into still travels, as it did before this rule. */
  casts: Map<string, number>
}

/** Reads the snapshot rows this question needs, and no more. The caller passes
 *  a reader rather than an iterator, so how much of the snapshot to read is
 *  decided in one place instead of at every call site. */
export type WithheldRead = (filter?: { agentType: 'screenshot' }) => Iterable<RedLogEvent>

/** The recording a cast file belongs to. A recording is written as a root file
 *  and then as `.partNNNNNN` segments, and a segment answers for its root: one
 *  recording, one answer, however many files it is spread over. */
function castRoot(name: string): string {
  return name.replace(/\.part\d{6,}(?=\.cast$)/, '')
}

/** How many withheld commands a recording holds. The cast may be given as a bare
 *  file name (`term-1.cast`) or as a bundle id (`casts/term-1.cast`), and a
 *  segment answers for its root. This is the one place that answers the
 *  question: every caller asks it, so none can be handed the other kind of
 *  string and read `undefined` for a recording that does hold a withheld row. */
export function withheldCastCount(withheld: WithheldAttachments | undefined, cast: string): number {
  if (!withheld) return 0
  return withheld.casts.get(castRoot(cast.startsWith('casts/') ? cast.slice('casts/'.length) : cast)) ?? 0
}

/** A session row that may say which cast a recording id names: one of the
 *  built-in terminal that RedLog wrote in process, or any session row written
 *  before the stamp existed, whatever its `source`. An unstamped row only adds
 *  a cast to the hold, so a recording imported from before the stamp keeps its
 *  hold. */
function isRecordingSessionRow(event: RedLogEvent): boolean {
  const kind = kindOf(event)?.id
  if (kind !== 'shell:session_start' && kind !== 'shell:session_end') return false
  return isBuiltinTerminalRecording(event.data) || !Object.prototype.hasOwnProperty.call(event.data, '_ingest')
}

/**
 * The one place that answers "which attachments belong to withheld rows"
 * (Spec 077 FR-046). `verdict` is `deliver`'s answer for a row. A screenshot
 * file is withheld when ANY screenshot row naming it is withheld, for that
 * row's reason (first of do-not-export, cleared, out-of-scope, unanswered when
 * they disagree). A recording that holds a **do-not-export** command does not
 * travel at all — RedLog never trims one. Out-of-scope and unanswered rows in a
 * recording do not stop it (Q11 (B)).
 *
 * A command on a personal domain is left out as a row, as it always was, and
 * the recording it was typed into still travels: `scope.personalDomains`
 * defaults to loopback, so one `curl http://127.0.0.1:8000/admin` would
 * otherwise cost every default project its recording. The one thing a personal
 * domain still withholds is a screenshot, whose own row is left out and whose
 * file would otherwise travel unattributed; that verdict loses to the four
 * above.
 *
 * A row belongs to a recording one of three ways. Its `data.io.ref` names the
 * file, and only a `command_end` ever carries one. Failing that, its
 * `data.recordingId` names the recording it was typed into, and the session row
 * that opened that recording names the file (`castPath`). Failing both, its
 * `data.terminalId` names a pane — and a pane outlives a project switch, so it
 * can hold more than one recording under the same id
 * (`test/terminal-session-rotation.test.ts`). A row that cannot say which
 * recording it was typed into therefore holds back **every** recording of its
 * pane: the rule fails closed rather than guess, and with one recording per
 * terminal that is exactly the pane's one recording. The recording map is
 * built from every in-process session row, and the pane map from every row,
 * not only the withheld ones, because the session row that names a recording
 * is usually not itself withheld. A recording id names only the casts that
 * an in-process or unstamped session row gives it (isRecordingSessionRow). A
 * withheld row whose recording id no such row names falls back to its pane.
 * A `.partNNNNNN` segment answers for its root.
 *
 * Commands are counted, not rows: a marked command's background output rows
 * share its `command_id` and count once. A row with no `command_id` counts as
 * itself.
 *
 * How much of the snapshot this reads is decided here, from what can be
 * withheld: the screenshot rows, once, always (any reason can withhold one);
 * every row, once, unfiltered, only when `anyDoNotExport` says the operator
 * excluded something, because only that holds a recording back. The plan
 * resolves again on every checkbox toggle, so a project with nothing excluded
 * reads the screenshot rows only.
 */
export function withheldAttachments(
  read: WithheldRead,
  options: { scope?: ScopeForSanitize; verdict: DeliveryVerdict; anyDoNotExport: boolean }
): WithheldAttachments {
  const screenshots = new Map<string, WithheldReason>()
  const casts = new Map<string, number>()

  // A screenshot row is `agentType === 'screenshot'` with a `filename`, the
  // same test the listing and the counts apply. A marked command that happens
  // to carry a filename is a command: it belongs to its recording, and it must
  // not hide a screenshot of that name. Written once, because the kind ratchet
  // counts every literal comparison in `src/`.
  const isScreenshotRow = (row: { agentType: string; data: Record<string, unknown> }): boolean =>
    row.agentType === 'screenshot' && typeof row.data.filename === 'string'
  const noteScreenshot = (event: RedLogEvent): void => {
    const verdict = options.verdict(event)
    const reason = verdict ?? (isPersonalDomain(event.targetId, options.scope) ? 'personal-domain' : null)
    if (!reason) return
    const filename = event.data.filename as string
    const held = screenshots.get(filename)
    if (held === undefined || reasonRank(reason) < reasonRank(held)) screenshots.set(filename, reason)
  }

  if (!options.anyDoNotExport) {
    for (const event of read({ agentType: 'screenshot' })) if (isScreenshotRow(event)) noteScreenshot(event)
    return { screenshots, casts }
  }

  // Which cast a recording id names is read from the session rows RedLog's own
  // terminal code writes in process, the rule queryBuiltinTerminalSessionStart
  // applies (#328), and from unstamped session rows, which only hold more. The pane's shell hook writes through the API or the spool,
  // and so can anything that holds the project token: a row from there that
  // pairs a recording id with another cast would otherwise send a marked
  // command's real cast out. Every cast those rows name for one recording is
  // held, so a disagreement holds them all.
  const castsOfRecording = new Map<string, Set<string>>()
  const castsOfTerminal = new Map<string, Set<string>>()
  const withheld: WithheldRow[] = []
  for (const event of read()) {
    const terminal = typeof event.data.terminalId === 'string' ? event.data.terminalId : null
    const castPath = typeof event.data.castPath === 'string' ? event.data.castPath : null
    const recording = typeof event.data.recordingId === 'string' ? event.data.recordingId : null
    if (castPath) {
      const name = path.basename(castPath)
      if (recording && isRecordingSessionRow(event)) {
        const set = castsOfRecording.get(recording) ?? new Set<string>()
        set.add(name)
        castsOfRecording.set(recording, set)
      }
      if (terminal) {
        const set = castsOfTerminal.get(terminal) ?? new Set<string>()
        set.add(name)
        castsOfTerminal.set(terminal, set)
      }
    }
    if (isScreenshotRow(event)) { noteScreenshot(event); continue }
    if (options.verdict(event) === 'do-not-export') withheld.push({ id: event.id, agentType: event.agentType, data: event.data, reason: 'do-not-export' })
  }

  const commands = new Map<string, Set<string>>()
  for (const row of withheld) {
    const io = row.data.io as { ref?: unknown } | undefined
    const recording = typeof row.data.recordingId === 'string' ? castsOfRecording.get(row.data.recordingId) : undefined
    const terminal = typeof row.data.terminalId === 'string' ? row.data.terminalId : null
    const names = typeof io?.ref === 'string' ? [path.basename(io.ref)]
      : recording ? [...recording]
      : terminal ? [...(castsOfTerminal.get(terminal) ?? [])]
      : []
    if (!names.length) continue
    const key = typeof row.data.command_id === 'string' ? row.data.command_id : `row:${row.id}`
    for (const name of names) {
      const root = castRoot(name)
      const set = commands.get(root) ?? new Set<string>()
      set.add(key)
      commands.set(root, set)
    }
  }
  for (const [name, set] of commands) casts.set(name, set.size)
  return { screenshots, casts }
}

/** What `attachmentListingFold` is asked at the end: nothing here is needed
 *  while the Events go by, so the rows the export withholds can be found
 *  after the walk that selects. */
export interface AttachmentListingOptions {
  exclude?: ReadonlySet<string>
  bounded?: boolean
  include?: ReadonlySet<string>
  withheld?: WithheldAttachments
}

export interface AttachmentListingFold {
  /** A selected, already approved Event. */
  add(event: RedLogEvent): void
  /** An Event of the context recordings are attributed from. For a whole
   *  project that is the selection itself: both are called for each Event. */
  addContext(event: RedLogEvent): void
  done(projectDir: string, options?: AttachmentListingOptions): ExportAttachment[]
}

/**
 * The attachment listing, one Event at a time.
 *
 * It used to read the selected Events six times (screenshot targets, cast
 * sources, cast attribution, cast references, body refs, artifacts), and each
 * read was a walk of the whole snapshot through `deliver`. Two of those reads
 * needed the answer of an earlier one: which recording a terminal has, known
 * only after every Event had gone by. So what depends on it is kept by
 * terminal and settled in `done`:
 *   - a row with no `io.ref` counts for its terminal's recording
 *     (`terminalTargets`, `terminals`);
 *   - a recording named only by `io.ref` takes its source from the first such
 *     row that has a terminal, unless a `castPath` or a segment named it
 *     (`firstTerminalOfRef`).
 * Only names and targets are kept, never an Event.
 */
export function attachmentListingFold(): AttachmentListingFold {
  const shotTargets = new Map<string, Set<string>>()
  const castSource = new Map<string, string>()
  const castOfTerminal = new Map<string, string>()
  const refTargets = new Map<string, Set<string>>()
  const terminalTargets = new Map<string, Set<string>>()
  const firstTerminalOfRef = new Map<string, string>()
  const namedCasts = new Set<string>()
  const terminals = new Set<string>()
  const bodyTargets = new Map<string, Set<string>>()
  const binaryBodies = new Set<string>()
  const artifactTargets = new Map<string, Set<string>>()
  /** The set under `key`, made if it is not there: an entry with no target is
   *  still an entry, and the cast lookup below tells the two apart. */
  const targetsOf = (map: Map<string, Set<string>>, key: string, target: string | null | undefined): void => {
    const set = map.get(key) ?? new Set<string>()
    if (target) set.add(target)
    map.set(key, set)
  }

  const add = (e: RedLogEvent): void => {
    // Screenshots: the event that took each one names its target.
    if (e.agentType === 'screenshot' && typeof e.data.filename === 'string') targetsOf(shotTargets, e.data.filename, e.targetId)

    // Casts this selection refers to, by name or through its terminal.
    const io = e.data.io as { ref?: unknown } | undefined
    for (const value of [io?.ref, e.data.castPath]) if (typeof value === 'string') namedCasts.add(path.basename(value))
    if (typeof e.data.terminalId === 'string') terminals.add(e.data.terminalId)
    if (Array.isArray(e.data.castSegments)) {
      for (const segment of e.data.castSegments as Array<{ path?: unknown }>) {
        if (typeof segment.path === 'string') namedCasts.add(path.basename(segment.path))
      }
    }

    // HTTP bodies stored beside the events that reference them.
    for (const key of BODY_REF_FIELDS) {
      const ref = e.data[key] as { sha256?: unknown; encoding?: unknown } | undefined
      if (!ref || typeof ref.sha256 !== 'string') continue
      if (ref.encoding === 'base64') binaryBodies.add(ref.sha256)
      targetsOf(bodyTargets, ref.sha256, e.targetId)
    }

    // Operator-added artifacts (#221): the event that added each names it and
    // its target; one not tied to an exported event does not travel.
    const stored = storedArtifactOf(e)
    if (stored) targetsOf(artifactTargets, stored, e.targetId)
  }

  // Casts: a command run in the built-in terminal carries `io.ref`, the cast
  // it was recorded into, and its target. A session event may name the cast
  // for its terminal; the terminal's commands then count for it too.
  const addContext = (e: RedLogEvent): void => {
    const castPath = typeof e.data.castPath === 'string' ? e.data.castPath : null
    const term = typeof e.data.terminalId === 'string' ? e.data.terminalId : null
    if (Array.isArray(e.data.castSegments)) {
      for (const part of e.data.castSegments as Array<{ path?: unknown }>) {
        if (typeof part.path === 'string') {
          const name = path.basename(part.path)
          if (term) castSource.set(name, term)
        }
      }
    }
    if (castPath && term) {
      castOfTerminal.set(term, path.basename(castPath))
      castSource.set(path.basename(castPath), term)
    }
    const io = e.data.io as { ref?: unknown } | undefined
    if (typeof io?.ref === 'string') {
      const name = path.basename(io.ref)
      if (!name) return
      targetsOf(refTargets, name, e.targetId)
      if (term && !firstTerminalOfRef.has(name)) firstTerminalOfRef.set(name, term)
    } else if (term) {
      targetsOf(terminalTargets, term, e.targetId)
    }
  }

  const done = (projectDir: string, options: AttachmentListingOptions = {}): ExportAttachment[] => {
    const exclude = options.exclude ?? new Set<string>()
    const out: ExportAttachment[] = []
    const status = (id: string, base: ExportAttachmentStatus): ExportAttachmentStatus =>
      base === 'included' && exclude.has(id) ? 'excluded-by-operator' : base

    const shotsDir = path.join(projectDir, 'screenshots')
    const shotFiles = new Set(fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir) : [])
    for (const name of new Set([...(options.bounded ? [] : shotFiles), ...shotTargets.keys()])) {
      if (options.withheld?.screenshots.has(name)) continue
      if (!shotTargets.has(name) && isAutomaticShotFile(name)) continue
      const id = `screenshots/${name}`
      const targets = shotTargets.get(name) ?? new Set<string>()
      const bytes = sizeOf(path.join(shotsDir, name))
      if (bytes === null && !shotTargets.has(name)) continue
      out.push({
        id, kind: 'screenshot', bytes, ...(bytes === null ? {} : { unredactable: true }), targets: [...targets].sort(), attribution: attribution(targets),
        status: bytes === null ? 'missing' : status(id, 'included')
      })
    }

    // What waited for every terminal's recording to be known.
    const castTargets = new Map<string, Set<string>>()
    for (const [name, targets] of refTargets) castTargets.set(name, new Set(targets))
    for (const [term, targets] of terminalTargets) {
      const name = castOfTerminal.get(term)
      if (!name) continue
      const set = castTargets.get(name) ?? new Set<string>()
      for (const target of targets) set.add(target)
      castTargets.set(name, set)
    }
    const sourceOf = (name: string): string | undefined => castSource.get(name) ?? firstTerminalOfRef.get(name)
    const referencedCasts = new Set(namedCasts)
    for (const term of terminals) {
      const name = castOfTerminal.get(term)
      if (name !== undefined) referencedCasts.add(name)
    }
    const castsDir = path.join(projectDir, 'casts')
    {
      const castFiles = fs.existsSync(castsDir) ? fs.readdirSync(castsDir) : []
      for (const name of new Set([...(options.bounded ? castFiles.filter(name=>referencedCasts.has(name) || referencedCasts.has(castRoot(name))) : castFiles), ...referencedCasts])) {
        const size = sizeOf(path.join(castsDir, name))
        if (size === null && !referencedCasts.has(name)) continue
        const bytes = size === null ? null : completeLinePrefix(path.join(castsDir, name), size)
        const id = `casts/${name}`
        const root = castRoot(name)
        const targets = castTargets.get(name) ?? castTargets.get(root) ?? new Set<string>()
        const source = sourceOf(name) ?? sourceOf(root)
        // A recording is never trimmed, so one that holds a withheld row does not
        // travel at all. That outranks every other reason, and no request can put
        // it back: `include` is not consulted for it.
        const held = withheldCastCount(options.withheld, name)
        out.push({
          id, kind: 'cast', bytes, ...(bytes === null ? {} : { frozenBytes: bytes, unredactable: true }), targets: [...targets].sort(), attribution: attribution(targets),
          // Never excluded by scope: RedLog does not trim a recording, so an
          // out-of-scope command inside it stays unless the operator drops it.
          status: bytes === null ? 'missing' : held > 0 ? 'contains-withheld'
            : status(id, options.bounded && !options.include?.has(id) ? 'excluded-by-policy' : 'included'),
          ...(held > 0 && bytes !== null ? { withheldRows: held } : {}),
          ...(source ? { source } : {})
        })
      }
    }

    const bodiesDir = path.join(projectDir, 'http-bodies')
    for (const [hash, targets] of bodyTargets) {
      const id = `http-bodies/${hash}.body`
      const bytes = sizeOf(path.join(bodiesDir, `${hash}.body`))
      out.push({
        id, kind: 'httpBody', bytes, ...(bytes !== null && binaryBodies.has(hash) ? { unredactable: true } : {}), targets: [...targets].sort(), attribution: attribution(targets),
        status: bytes === null ? 'missing' : status(id, 'included')
      })
    }

    for (const [id, targets] of artifactTargets) {
      const bytes = sizeOf(path.join(projectDir, id))
      out.push({
        id, kind: 'artifact', bytes, ...(bytes === null ? {} : { unredactable: true }), targets: [...targets].sort(), attribution: attribution(targets),
        status: bytes === null ? 'missing' : status(id, 'included')
      })
    }

    return out.sort((a, b) => compareCodeUnits(a.id, b.id))
  }

  return { add, addContext, done }
}
