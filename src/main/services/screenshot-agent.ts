import { clipboard, desktopCapturer, nativeImage, screen, type NativeImage } from 'electron'
import crypto from 'crypto'
import path from 'path'
import fs from 'fs'
import { ingestEvent } from '../../core/ingest'
import { noteCaptureError, clearCaptureError, getCaptureError, type CapturePrerequisite, type PeriodicScreenshotStatus } from '../../core/capture-health'
import { currentScreenRecording } from './capture-prerequisites'
import { getProjectDir, dbGeneration, dbReadOnly } from '../../core/db/index'
import { eventBus } from '../../core/event-bus'
import { dHashFromBgra, hammingDistance } from '../../core/dhash'
import type { ProjectIdentity } from '../../core/project-runtime'
import type { RedLogConfig } from '../../core/config'

/** The shortest interval a periodic capture runs at, whatever the file says. */
const PERIODIC_MIN_INTERVAL_SEC = 10
/** C3.4: under this much free space on the project's volume the periodic
 *  timer stops itself, with a capture-health error (lead decision; the owner
 *  may change it). A capture someone asks for is not held by it. */
const PERIODIC_MIN_FREE_BYTES = 1024 * 1024 * 1024

/** Free bytes on the volume holding the open project, or null when it cannot
 *  be read (which holds nothing back). */
function freeProjectBytes(): number | null {
  try {
    const { bavail, bsize } = fs.statfsSync(getProjectDir())
    const bytes = bavail * bsize
    return bsize > 0 && bytes >= 0 && Number.isSafeInteger(bytes) ? bytes : null
  } catch { return null }
}

/** `screenshot.periodic` as config-apply hands it over (owner ruling
 *  2026-12-25 §3). `enabled` is the switch: an old file's top-level
 *  `screenshot.intervalSec` is not read, so an upgrade never starts the timer. */
/** What `sweepArtifactStore('screenshot', …)` reads: the store's size cap,
 *  the scope that pins in-scope frames, and the unpicked periodic frames' own
 *  budget. */
export type ScreenshotStoreCap = Pick<RedLogConfig, 'retention'> & { scope?: { targets?: string[] }; periodicMaxBytes?: number }

interface PeriodicCapture {
  enabled: boolean
  intervalSec: number
  /** dHash bits a frame must differ by from the last periodic frame to be
   *  stored; 0 stores every frame whose bytes changed. */
  diffThreshold: number
}

/** How long a frame held at the moment of a shortcut stays usable. */
const HELD_FRAME_TTL_MS = 120_000

/** A grabbed frame, encoded. The NativeImage is not kept: a frame held for a
 *  marker waits up to HELD_FRAME_TTL_MS, and only the JPEG is ever written. */
interface Frame {
  jpeg: Buffer
  width: number
  height: number
  displayId: string | null
  /** when the pixels were taken, which for a held frame is before the event */
  at: number
  /** The frame's dHash, taken only for a periodic capture. */
  dHash?: bigint
}

/** Hides RedLog's own windows; resolves to the function that brings them back. */
export type WindowHider = () => Promise<() => void>

export interface CaptureOptions {
  /** Use the frame held when the marker shortcut fired, if this is its token. */
  heldFrame?: string
  /** Take RedLog's windows (main and HUD) off the screen for the capture. */
  hideOwnWindows?: boolean
  /** The operator's selected target, passed by the in-app capture. Used for a
   *  `manual` capture only: an `api` capture has no operator selection behind
   *  it and records none. */
  targetId?: string
  /** A frame from somewhere other than the screen (a pasted image). Internal:
   *  the IPC never passes one. */
  frame?: Frame
  /** When the operator pasted it: the row says so as `captured_at`, since it
   *  is written once the Undo window has closed. */
  pastedAt?: number
  /** The database `frame` was taken in (dbGeneration). A capture whose frame
   *  is from another one (a project switched during the read) writes nothing. */
  generation?: number
}

/** A pasted image larger than this, encoded, is refused rather than stored. */
const PASTE_MAX_BYTES = 50 * 1024 * 1024

/** The first image entry on the system clipboard, decoded; null when none. */
async function readClipboardImage(): Promise<NativeImage | null> {
  for (const item of await clipboard.read()) {
    const type = item.types.find((t) => t.startsWith('image/'))
    if (!type) continue
    const blob = await item.getType(type)
    if (!(blob instanceof Blob)) continue
    return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()))
  }
  return null
}

/** `token` and a positive `undoMs` when the paste waits for its Undo window;
 *  `undoMs: 0` and no token when it was saved at once (one image over the
 *  waiting cap on its own). */
export type PasteResult = { ok: true; token?: string; ref?: string; undoMs: number } | { ok: false; reason: 'no-image' | 'too-large' | 'project-changed' | 'failed' }
export type DiscardPasteResult = { ok: true } | { ok: false; reason: 'unknown' }

/** C3.4 (UI v2 spec §3.3e): a pasted image waits this long, in main's memory
 *  only, before it is written; Undo inside it means it never was. */
export const PASTE_UNDO_MS = 5000
/** At most this many pastes wait per project, and this many bytes in all;
 *  past either, the oldest is written at once. */
const PASTE_PENDING_MAX = 3
const PASTE_PENDING_BYTES = 20 * 1024 * 1024

/** A paste inside its Undo window. `generation` is the database it was made
 *  in (dbGeneration): a switch, a close or a reopen is another one. */
interface PendingPaste {
  token: string
  /** Names the paste in capture health if its save fails. Not the token: it
   *  takes nothing back, and the token never leaves main's reply. */
  ref: string
  frame: Frame; targetId?: string; generation: number; timer: ReturnType<typeof setTimeout> | null
}

export class ScreenshotAgent {
  // Held by reference and read when an event is written: the operator can be
  // changed in Settings while the project stays open.
  private identity: Readonly<ProjectIdentity> | null = null
  private quality = 85
  // UI/UX audit F2. A capture asked for from inside RedLog photographed
  // RedLog: ⌘⇧M raised the main window before the marker's screenshot, and
  // "Capture now" ran with the app in front. The frame the operator meant was
  // the one behind it. So the shortcut holds a frame before anything is
  // raised, and in-app captures hide RedLog's windows for the moment of the
  // grab. A held frame is never written unless a marker claims it.
  private held: { token: string; frame: Frame; generation: number } | null = null
  private hider: WindowHider | null = null
  private periodic: PeriodicCapture = { enabled: false, intervalSec: 60, diffThreshold: 5 }
  private timer: ReturnType<typeof setInterval> | null = null
  /** The last periodic frame stored, to leave out one that looks the same. */
  private lastPeriodic: { sha256: string; dHash: bigint | undefined } | null = null
  private periodicRunning = false
  private afterPeriodic: ((cap: ScreenshotStoreCap) => void) | null = null
  /** Why the periodic timer is held while it is switched on: the screen is
   *  locked, or the machine is asleep. A locked screen would be photographed
   *  as the lock screen; nobody is at the machine. The machine's state, not
   *  the project's: a project switch keeps it. */
  private suspendedFor = new Set<'lock' | 'sleep'>()
  /** A project is open to take periodic frames in: set when config-apply
   *  hands over a project's identity, cleared by stop(). Without it a lock
   *  and unlock at the project picker re-armed the timer with no project
   *  open (review of #437). */
  private projectOpen = false
  /** For capture health: since this project opened. */
  private periodicSkipped = 0
  private lastPeriodicAt: number | null = null
  private periodicError: { at: number; message: string } | null = null
  private storeCap: ScreenshotStoreCap = { retention: undefined }
  /** Pastes inside their Undo window, oldest first. */
  private pending = new Map<string, PendingPaste>()
  /** Timed paste writes started and not finished. One still writing when the
   *  project closes is cut by captureNow's generation check: lost, counted. */
  private pasteWritesInFlight = new Map<string, { counted: boolean }>()

  constructor(
    private readonly screenAccess: () => CapturePrerequisite = currentScreenRecording,
    private readonly clipboardImage: () => Promise<NativeImage | null> = readClipboardImage,
    private readonly freeBytes: () => number | null = freeProjectBytes
  ) {}

  /** A2: the image on the system clipboard, stored as a screenshot of this
   *  project, written into its screenshots folder, hashed (SHA-256) and
   *  recorded as a `screenshot` event like any capture. Main reads the
   *  clipboard itself: no image bytes cross from the renderer. Encoded as
   *  JPEG at the capture quality, because everything that serves, exports and
   *  retains screenshots reads JPEG.
   *
   *  C3.4: not written yet. The image waits PASTE_UNDO_MS in this process's
   *  memory, and the reply's token takes it back (discardPaste). Nothing of a
   *  paste taken back reaches the disk, the chain, the API or an export. The
   *  timer is here, not in the renderer: the toast only shows it. */
  async importClipboardImage(targetId?: string): Promise<PasteResult> {
    if (!this.identity?.operatorId || dbReadOnly()) return { ok: false, reason: 'failed' }
    // The paste belongs to the project open when it was made. The clipboard
    // read waits; a project switched meanwhile must not receive it.
    const generation = dbGeneration()
    const image = await this.clipboardImage().catch(() => null)
    if (!image || image.isEmpty()) return { ok: false, reason: 'no-image' }
    const { width, height } = image.getSize()
    const jpeg = image.toJPEG(this.quality)
    if (jpeg.length === 0 || width === 0 || height === 0) return { ok: false, reason: 'no-image' }
    if (jpeg.length > PASTE_MAX_BYTES) return { ok: false, reason: 'too-large' }
    if (dbGeneration() !== generation) { jpeg.fill(0); return { ok: false, reason: 'project-changed' } }
    if (!this.identity?.operatorId || dbReadOnly()) { jpeg.fill(0); return { ok: false, reason: 'failed' } }
    const frame: Frame = { jpeg, width, height, displayId: null, at: Date.now() }
    // One image over the waiting cap on its own would be written at once by the
    // cap below while the reply offered an Undo that could only come too late.
    // It is saved now, and the reply says so.
    if (jpeg.length > PASTE_PENDING_BYTES) {
      try {
        const saved = await this.captureNow('paste', undefined, { frame, generation, pastedAt: frame.at, ...(targetId ? { targetId } : {}) })
        if (saved) return { ok: true, undoMs: 0 }
        return { ok: false, reason: dbGeneration() !== generation ? 'project-changed' : 'failed' }
      } finally { jpeg.fill(0) }
    }
    const token = crypto.randomBytes(16).toString('hex')
    const ref = crypto.randomBytes(8).toString('hex')
    const paste: PendingPaste = { token, ref, frame, ...(targetId ? { targetId } : {}), generation, timer: null }
    this.pending.set(token, paste)
    paste.timer = setTimeout(() => { void this.commitPaste(token) }, PASTE_UNDO_MS)
    // Over the cap, the oldest is written now rather than held longer.
    for (const [oldest] of this.pending) {
      if (!this.overPasteCap()) break
      void this.commitPaste(oldest)
    }
    return { ok: true, token, ref, undoMs: PASTE_UNDO_MS }
  }

  /** Undo of a paste in its window. Only a token of a paste made in the
   *  database open now: one from another project, or already written, or never
   *  given out, is refused. The image's bytes are zeroed. */
  discardPaste(token: unknown): DiscardPasteResult {
    const paste = typeof token === 'string' ? this.pending.get(token) : undefined
    if (!paste || paste.generation !== dbGeneration()) return { ok: false, reason: 'unknown' }
    this.takePaste(paste.token)
    paste.frame.jpeg.fill(0)
    return { ok: true }
  }

  /** Before the database closes (project close, switch, quit): every paste
   *  still waiting is written now, synchronously, since no Undo came. One that
   *  cannot be (the project went read-only, or the write fails) is dropped; only
   *  how many is logged. */
  commitPendingPastesSync(): void {
    // A timed write still in flight is cut when the database closes. Counted
    // once: a second close before it settles does not count it again.
    let dropped = 0
    for (const write of this.pasteWritesInFlight.values()) if (!write.counted) { write.counted = true; dropped++ }
    for (const token of [...this.pending.keys()]) {
      const paste = this.takePaste(token)
      if (!paste) continue
      try {
        if (paste.generation !== dbGeneration() || !this.storePasteSync(paste)) dropped++
      } catch { dropped++ } finally { paste.frame.jpeg.fill(0) }
    }
    if (dropped > 0) console.error(`[screenshot] ${dropped} pasted image(s) were not written before the project closed`)
  }

  /** How many pastes wait, for tests and diagnostics. */
  pendingPasteCount(): number { return this.pending.size }

  private overPasteCap(): boolean {
    let bytes = 0
    for (const p of this.pending.values()) bytes += p.frame.jpeg.length
    return this.pending.size > PASTE_PENDING_MAX || bytes > PASTE_PENDING_BYTES
  }

  private takePaste(token: string): PendingPaste | null {
    const paste = this.pending.get(token)
    if (!paste) return null
    this.pending.delete(token)
    if (paste.timer) clearTimeout(paste.timer)
    return paste
  }

  /** The window closed with no Undo: write it, in the database it was pasted
   *  in. A failure is reported as any capture's is (capture health). */
  private async commitPaste(token: string): Promise<string | null> {
    const paste = this.takePaste(token)
    if (!paste) return null
    const started = Date.now()
    let saved: string | null = null
    this.pasteWritesInFlight.set(paste.ref, { counted: false })
    try {
      saved = await this.captureNow('paste', undefined, { frame: paste.frame, generation: paste.generation, pastedAt: paste.frame.at, ...(paste.targetId ? { targetId: paste.targetId } : {}) })
    } finally {
      this.pasteWritesInFlight.delete(paste.ref)
      paste.frame.jpeg.fill(0)
    }
    // The operator saw "Image pasted" and may think it is kept. Said through
    // capture health, marked as a paste, so the renderer can say it in a
    // toast. Not after a project close: that is the dropped count's.
    // `ref` names this paste, so only its own page says it; `cause` is a
    // known cause by name, so the toast never carries OS text or a path.
    if (!saved && paste.generation === dbGeneration()) {
      const underlying = getCaptureError('screenshot')
      const fresh = underlying && underlying.at >= started ? underlying.message : ''
      const cause = dbReadOnly() ? 'read-only' as const : /ENOSPC|no space left/i.test(fresh) ? 'disk-full' as const : undefined
      const why = fresh ? `: ${fresh}` : cause === 'read-only' ? ': the project became read-only' : ''
      noteCaptureError('screenshot', new Error(`A pasted screenshot was not saved${why}`), { kind: 'paste', ref: paste.ref, ...(cause ? { cause } : {}) })
    }
    return saved
  }

  /** commitPaste's write, synchronous, for the moment before the database
   *  closes. False when nothing was written. */
  private storePasteSync(paste: PendingPaste): boolean {
    const identity = this.identity
    if (!identity?.operatorId || dbReadOnly()) return false
    const { jpeg } = paste.frame
    const sha256 = crypto.createHash('sha256').update(jpeg).digest('hex')
    const { filename, filepath } = this.newScreenshotFile('paste')
    fs.writeFileSync(filepath, jpeg)
    let evt: ReturnType<typeof ingestEvent> = null
    try {
      evt = ingestEvent('screenshot', this.screenshotData('paste', filepath, filename, paste.frame, sha256, { captured_at: paste.frame.at }), {
        engagementId: identity.engagementId,
        operatorId: identity.operatorId,
        bypassPause: true,
        ...(paste.targetId ? { targetId: paste.targetId, targetVia: 'operator-selected' as const } : {})
      })
    } finally {
      if (!evt) fs.rmSync(filepath, { force: true })
    }
    return evt !== null
  }

  setWindowHider(hider: WindowHider | null): void { this.hider = hider }

  /** Run after each periodic frame is stored: main applies the screenshot
   *  store's size cap (`retention.screenshots`) there, which otherwise runs
   *  only at project open. */
  setAfterPeriodicCapture(fn: ((cap: ScreenshotStoreCap) => void) | null): void { this.afterPeriodic = fn }

  /** Grab the current screen now, keep it in memory only, and return a token a
   *  later capture can claim it with. Null when nothing could be grabbed. */
  async holdFrame(): Promise<string | null> {
    if (!this.identity?.operatorId) return null
    const generation = dbGeneration()
    const frame = await this.grabFrame().catch((e) => { noteCaptureError('screenshot', e); return null })
    if (!frame) { this.held = null; return null }
    const token = crypto.randomBytes(8).toString('hex')
    this.held = { token, frame, generation }
    return token
  }

  private takeHeld(token: string | undefined): Frame | null {
    const h = this.held
    if (!token || !h || h.token !== token) return null
    this.held = null
    // A frame held in another project's session is not this one's.
    if (h.generation !== dbGeneration()) return null
    return Date.now() - h.frame.at <= HELD_FRAME_TTL_MS ? h.frame : null
  }

  /** One frame of the display the operator is working on — the one under the
   *  cursor — rather than always the primary display. */
  private async grabFrame(withDHash = false): Promise<Frame | null> {
    // Without Screen Recording permission macOS still hands back a frame: the
    // wallpaper, with every window missing. It is not a picture of the screen
    // and must not be stored as one (#688).
    if (this.screenAccess().state === 'missing') {
      noteCaptureError('screenshot', new Error('Screen Recording permission is not granted; nothing was recorded'))
      return null
    }
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const { width, height } = display.size
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width, height }
    })
    // An empty source list is a failure, not "nothing to capture".
    //
    // There is always a screen; `getSources` returning none means the
    // capture backend could not enumerate it. Observed on Windows 11 /
    // Chromium 152 in a single-display session — `types: ['screen']` came
    // back empty while `types: ['window']` returned six. Whatever the
    // upstream cause, the effect here was that every periodic capture
    // silently did nothing: no event, no error, and capture-health still
    // reading `state: "idle"`, which is what it says before the first
    // screenshot of a fresh project. "Not yet" and "never again" looked
    // identical, so an operator relying on periodic screenshots would find
    // out at write-up time.
    if (!sources.length) {
      noteCaptureError('screenshot', new Error(
        `desktopCapturer returned no screen sources (${screen.getAllDisplays().length} display(s) known)`
      ))
      return null
    }
    const source = sources.find((src) => src.display_id === String(display.id)) ?? sources[0]
    const image = source.thumbnail
    const jpeg = image.toJPEG(this.quality)
    // An empty frame is a FAILURE, and it must never become evidence.
    //
    // Windows 11 / Chromium 152 hands back the right number of screen
    // sources with every thumbnail empty: `getSize()` 0x0, `isEmpty()`
    // true, `toJPEG()` 0 bytes, at every `thumbnailSize` we asked for
    // (window sources on the same box are fine). Nothing below this point
    // notices — the sha256 of zero bytes is a perfectly good hash — so a
    // deliberate capture wrote a 0-byte .jpg, ingested a screenshot event
    // for it, showed it in the Screenshots grid as a captured frame, and
    // exported it into the evidence bundle, where the verifier confirmed
    // its sha256 and reported the file verified. A bundle that certifies a
    // blank screenshot as a screenshot is worse than one with no screenshot
    // in it: it is a claim about the engagement that is not true.
    if (jpeg.length === 0 || image.isEmpty()) {
      const { width: tw, height: th } = image.getSize()
      noteCaptureError('screenshot', new Error(
        `screen capture came back empty (${sources.length} source(s), thumbnail ${tw}x${th}, ` +
        `${screen.getAllDisplays().length} display(s)) — nothing was recorded`
      ))
      return null
    }
    const frame: Frame = { jpeg, width, height, displayId: source.display_id || null, at: Date.now() }
    if (withDHash) {
      try { frame.dHash = dHashFromBgra(image.resize({ width: 9, height: 8, quality: 'good' }).toBitmap()) } catch { /* compared by bytes alone */ }
    }
    return frame
  }

  /** Screenshots someone asks for — the operator (manual, a marker, a paste)
   *  or their agent (POST /api/screenshot) — always land. Since the owner's
   *  ruling of 2026-12-25 (§3, revising ruling 7) the operator may also turn
   *  on periodic capture (`periodic`), off by default. "Screenshot when a
   *  command ends" stays removed: an old file's `captureOnCommand`, and its
   *  top-level `intervalSec` / `diffThreshold`, are not passed in. */
  configure(opts: {
    identity?: Readonly<ProjectIdentity>
    quality?: number
    periodic?: PeriodicCapture
    storeCap?: ScreenshotStoreCap
  }): void {
    let rearm = false
    if (opts.identity && (opts.identity !== this.identity || !this.projectOpen)) { this.identity = opts.identity; this.projectOpen = true; rearm = true }
    if (opts.quality) this.quality = opts.quality
    if (opts.storeCap) this.storeCap = opts.storeCap
    if (opts.periodic) {
      const p = opts.periodic
      const intervalSec = Number.isFinite(p.intervalSec) ? Math.max(PERIODIC_MIN_INTERVAL_SEC, Math.floor(p.intervalSec)) : 60
      const diffThreshold = Number.isFinite(p.diffThreshold) ? Math.min(64, Math.max(0, Math.floor(p.diffThreshold))) : 5
      const next = { enabled: p.enabled === true, intervalSec, diffThreshold }
      const now = this.periodic
      if (next.enabled !== now.enabled || next.intervalSec !== now.intervalSec || (next.enabled && !this.timer)) rearm = true
      this.periodic = next
    }
    // A save of the cap or of another screenshot field leaves the timer's
    // phase alone.
    if (rearm) this.applyTimer()
  }

  private applyTimer(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    // A read-only project (archived, or an imported bundle) stores nothing:
    // no timer to tick in it (UI v2 §10.2). Nor while the screen is locked or
    // the machine asleep.
    if (!this.periodic.enabled || !this.projectOpen || !this.identity?.operatorId || dbReadOnly() || this.suspendedFor.size > 0) return
    this.timer = setInterval(() => { void this.capturePeriodic() }, this.periodic.intervalSec * 1000)
    this.timer.unref?.()
  }

  /** One periodic frame. Nothing is grabbed while recording is paused, and a
   *  frame that looks like the last stored one is not stored. One at a time:
   *  a slow grab does not let a second tick start beside it. */
  private async capturePeriodic(): Promise<void> {
    if (this.periodicRunning || eventBus.paused || this.suspendedFor.size > 0) return
    // The disk is nearly full: stop, and say so. A change in Settings or the
    // next project open starts the timer again, and this check runs again.
    let free: number | null = null
    try { free = this.freeBytes() } catch { /* unreadable: hold nothing back */ }
    if (free !== null && free < PERIODIC_MIN_FREE_BYTES) {
      if (this.timer) { clearInterval(this.timer); this.timer = null }
      const err = new Error('Periodic screenshots stopped: less than 1 GB of disk space is free')
      this.periodicError = { at: Date.now(), message: err.message }
      noteCaptureError('screenshot', err)
      return
    }
    this.periodicRunning = true
    const skippedBefore = this.periodicSkipped
    try {
      const stored = await this.captureNow('periodic')
      if (stored) {
        try { this.afterPeriodic?.(this.storeCap) } catch (e) { noteCaptureError('screenshot', e) }
      }
      // A tick that worked clears the periodic error, a frame left out as
      // unchanged included: a static screen must not stay in `error`. A
      // failure is recorded by captureNow for the periodic grab only, never
      // from another capture failing meanwhile.
      if (stored || this.periodicSkipped > skippedBefore) this.periodicError = null
    } finally {
      this.periodicRunning = false
    }
  }

  /** The project is closing: a frame held for a marker in it is not to be
   *  claimed by the next one, and the timer stops with it. */
  stop(): void {
    this.held = null
    // stopProject wrote every waiting paste first; whatever is left (a stop
    // without it) is dropped, its bytes zeroed.
    for (const token of [...this.pending.keys()]) this.takePaste(token)?.frame.jpeg.fill(0)
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    this.lastPeriodic = null
    this.periodicSkipped = 0; this.lastPeriodicAt = null; this.periodicError = null
    this.projectOpen = false
  }

  /** The screen locked (`lock`) or the machine went to sleep (`sleep`):
   *  the periodic timer stops until every reason has ended. A frame being
   *  grabbed now is not stored. */
  suspendPeriodic(why: 'lock' | 'sleep'): void {
    this.suspendedFor.add(why)
    if (this.timer) { clearInterval(this.timer); this.timer = null }
  }

  /** The screen unlocked or the machine woke. */
  resumePeriodic(why: 'lock' | 'sleep'): void {
    if (!this.suspendedFor.delete(why) || this.suspendedFor.size > 0) return
    this.applyTimer()
  }

  /** Periodic capture as capture health reports it (C3.4). One state, most
   *  binding first: switched off; cannot run here; held by the machine; held
   *  by the operator's pause; last tick failed; running. */
  periodicStatus(): PeriodicScreenshotStatus {
    const counts = { skippedUnchanged: this.periodicSkipped, ...(this.lastPeriodicAt !== null ? { lastFrameAt: this.lastPeriodicAt } : {}) }
    if (!this.periodic.enabled) return { state: 'off', ...counts }
    if (!this.projectOpen || !this.identity?.operatorId) return { state: 'unavailable', reason: 'no-project', ...counts }
    if (dbReadOnly()) return { state: 'unavailable', reason: 'read-only', ...counts }
    let access: CapturePrerequisite['state'] = 'unknown'
    try { access = this.screenAccess().state } catch { /* probe failed: say nothing */ }
    if (access === 'missing') return { state: 'unavailable', reason: 'no-permission', ...counts }
    if (this.suspendedFor.size > 0) return { state: 'suspended', reason: this.suspendedFor.has('sleep') ? 'asleep' : 'locked', ...counts }
    if (eventBus.paused) return { state: 'paused', ...counts }
    if (this.periodicError) return { state: 'error', lastError: this.periodicError, ...counts }
    return { state: 'running', ...counts }
  }

  /** A new file in this project's screenshots folder. The name carries
   *  milliseconds, which is not enough: two deliberate captures inside the
   *  same millisecond produced the same name and the second silently
   *  overwrote the first. A burst - the operator hitting the shortcut twice,
   *  or an agent posting to /api/screenshot in a loop - lost frames while every
   *  call reported success and every event pointed at a file that by then held
   *  a different picture. */
  private newScreenshotFile(trigger: string): { filename: string; filepath: string } {
    const dir = path.join(getProjectDir(), 'screenshots')
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    let filename = `${ts}_${trigger}.jpg`
    let filepath = path.join(dir, filename)
    for (let n = 2; fs.existsSync(filepath); n++) {
      filename = `${ts}_${trigger}-${n}.jpg`
      filepath = path.join(dir, filename)
    }
    return { filename, filepath }
  }

  /** The `screenshot` row's data. */
  private screenshotData(trigger: string, filepath: string, filename: string, frame: Frame, sha256: string, extra: Record<string, unknown>): Record<string, unknown> {
    return {
      trigger,
      filePath: filepath,
      filename,
      size: frame.jpeg.length,
      width: frame.width,
      height: frame.height,
      sha256,
      hash: sha256.slice(0, 16),
      ...(frame.displayId ? { display_id: frame.displayId } : {}),
      ...extra
    }
  }

  async captureNow(trigger: string, causeEventId?: string, opts: CaptureOptions = {}): Promise<string | null> {
    const identity = this.identity
    // Spec 073 FR-032: an archived project's session writes no file.
    if (!identity?.operatorId || dbReadOnly()) return null
    // A capture someone asked for — `manual` (shortcut, palette, marker),
    // `paste`, or `api` (POST /api/screenshot) — always lands: not skipped
    // because the screen looks like the last frame, and not because recording
    // is paused, which would lose a frame someone asked for and say
    // `captured: false` with no reason. A `periodic` one is the opposite on
    // both counts.
    const periodic = trigger === 'periodic'
    if (periodic && eventBus.paused) return null
    // The grab and the write each wait. A project switched in between would
    // get a frame the operator took in the previous one, linked by
    // `_causes` to an event that is not in it — or an event pointing at a
    // file in the previous project's folder.
    // A frame handed in was taken in `opts.generation`; one from another
    // database is refused here, before anything is written.
    const opened = opts.generation ?? dbGeneration()
    if (dbGeneration() !== opened) return null
    try {
      let frame = opts.frame ?? this.takeHeld(opts.heldFrame)
      const heldAt = frame && !opts.frame ? frame.at : null
      if (!frame) {
        const restore = opts.hideOwnWindows && this.hider ? await this.hider() : null
        try {
          frame = await this.grabFrame(periodic)
        } finally {
          restore?.()
        }
      }
      if (!frame || dbGeneration() !== opened) return null
      // The screen locked or the machine slept during the grab: the frame
      // may be the lock screen.
      if (periodic && this.suspendedFor.size > 0) return null
      const { jpeg } = frame
      const sha256 = crypto.createHash('sha256').update(jpeg).digest('hex')
      if (periodic) {
        const last = this.lastPeriodic
        if ((last && last.sha256 === sha256) || (last && this.periodic.diffThreshold > 0 && last.dHash !== undefined && frame.dHash !== undefined
          && hammingDistance(last.dHash, frame.dHash) < this.periodic.diffThreshold)) { this.periodicSkipped++; return null }
      }

      const { filename, filepath } = this.newScreenshotFile(trigger)
      // v0.6.97 D: 4K JPEGs at quality=80 land 800KB-1.5MB — writeFileSync
      // blocks the main thread for 5-15ms per shot (measured on APFS SSD).
      // With the 10s periodic timer that's not visible, but a burst (idle
      // trigger + marker + manual back-to-back) stacks into a jank spike.
      // fs.promises.writeFile off-loads the syscall to libuv's thread pool.
      // Paused during the grab: no file. Ingest would refuse the row, and a
      // crash before the clean-up would leave a frame no row judges.
      if (periodic && eventBus.paused) return null
      await fs.promises.writeFile(filepath, jpeg)
      if (dbGeneration() !== opened) {
        await fs.promises.rm(filepath, { force: true }).catch(() => {})
        return null
      }

      let evt: ReturnType<typeof ingestEvent> = null
      try { evt = ingestEvent('screenshot', this.screenshotData(trigger, filepath, filename, frame, sha256, {
        // A frame held at the shortcut predates this event; say when it was
        // taken. So does a paste written once its Undo window closed.
        ...(heldAt ? { captured_at: heldAt, held_for_marker: true } : {}),
        ...(opts.pastedAt ? { captured_at: opts.pastedAt } : {}),
        // v0.6.89 `_causes`: EventMarker (⌘⇧M) passes the marker event id so
        // focus chain walks link marker→screenshot→(later screenshot_deleted).
        ...(causeEventId ? { _causes: [causeEventId] } : {})
        // v0.9.5: the pause gate now lives in insertEvent, so the local
        // ambient-vs-manual check above needs to carry through to it —
        // otherwise a manual capture while paused writes the JPEG to disk and
        // then silently drops its event row, leaving an orphan file.
      }), {
        engagementId: identity.engagementId,
        operatorId: identity.operatorId,
        // A periodic frame obeys the pause gate in ingest as well: a pause that
        // lands between the check above and the write drops it there.
        ...(periodic ? {} : { bypassPause: true }),
        ...((trigger === 'manual' || trigger === 'paste') && opts.targetId ? { targetId: opts.targetId, targetVia: 'operator-selected' as const } : {})
      }) } catch (e) {
        // The picture is on disk but no event points at it: a file nothing in
        // the project accounts for. Remove it rather than leave one behind.
        await fs.promises.rm(filepath, { force: true }).catch(() => {})
        throw e
      }
      if (!evt) {
        // Same orphan, and the caller must not be told a screenshot was saved.
        await fs.promises.rm(filepath, { force: true }).catch(() => {})
        // A periodic frame dropped because recording was paused meanwhile is
        // the pause doing its job, not a failure.
        if (!(periodic && eventBus.paused)) {
          const err = new Error('The screenshot was captured but its event was not recorded')
          noteCaptureError('screenshot', err)
          if (periodic) this.periodicError = { at: Date.now(), message: err.message }
        }
        return null
      }
      if (periodic) { this.lastPeriodic = { sha256, dHash: frame.dHash }; this.lastPeriodicAt = Date.now(); this.periodicError = null }
      clearCaptureError('screenshot')
      return filepath
    } catch (e) {
      // Screenshot capture failure — forward to capture-health so a persistent
      // failure (permission denied / disk full / display asleep) surfaces on
      // StatusBar rather than silently swallowing (v0.6.86). It marks THIS
      // source `error`; it is not a `noteDbError`, which means evidence cannot
      // be written at all and takes the whole verdict dark.
      noteCaptureError('screenshot', e)
      if (periodic) this.periodicError = { at: Date.now(), message: e instanceof Error ? e.message : String(e) }
      return null
    }
  }
}

/** The part of Electron's powerMonitor periodic capture listens to. */
export interface PowerEvents {
  on(event: 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume', listener: () => void): unknown
  getSystemIdleState(idleThreshold: number): 'active' | 'idle' | 'locked' | 'unknown'
}

/** Periodic screenshots stop while the screen is locked or the machine
 *  sleeps (C3.4). A launch while locked starts held: the lock is read once
 *  here, on macOS and Windows, where Electron reports it. Lock events are
 *  macOS and Windows only; on Linux only sleep stops them. */
export function watchPowerState(agent: Pick<ScreenshotAgent, 'suspendPeriodic' | 'resumePeriodic'>, power: PowerEvents, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'darwin' || platform === 'win32') {
    try { if (power.getSystemIdleState(60) === 'locked') agent.suspendPeriodic('lock') } catch { /* unknown: hold nothing */ }
  }
  power.on('lock-screen', () => { agent.suspendPeriodic('lock') })
  power.on('unlock-screen', () => { agent.resumePeriodic('lock') })
  power.on('suspend', () => { agent.suspendPeriodic('sleep') })
  power.on('resume', () => { agent.resumePeriodic('sleep') })
}
