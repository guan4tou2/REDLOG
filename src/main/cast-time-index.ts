// Where a pane's .cast stood at a given moment (#94).
//
// A command's output is the byte range of the cast between its start and its
// end. Ingest used to take both ends from the cast's size when each event
// *arrived*, which is right only for a hook that sends command_start before the
// command runs. PowerShell's prompt hook sends start and end together after the
// command has finished, and a WSL shell that cannot reach the API spools both and
// is collected a minute later: either way the two arrive at the same size and
// every command recorded 0 bytes. The events carry their own times
// (`source_timestamp`), so the cast needs to answer "how many bytes had been
// written at time T".
//
// Frames are kept as windows: a frame within `coalesceMs` of the window's first
// frame joins it, so a flood of output costs one entry per window, not one per
// chunk. A time that falls inside a window is ambiguous by at most `coalesceMs`;
// `start` resolves it to the bytes before the window (a little of what preceded
// the command, never a lost first line of its output) and `end` to the bytes
// after it (never a lost last line).

export type CastEdge = 'start' | 'end'

export interface CastTimeIndexOptions {
  coalesceMs: number
  keepMs: number
  maxWindows: number
}

const DEFAULTS: CastTimeIndexOptions = { coalesceMs: 10, keepMs: 30 * 60_000, maxWindows: 50_000 }

export class CastTimeIndex {
  private readonly opts: CastTimeIndexOptions
  private first: number[] = []
  private last: number[] = []
  private before: number[] = []
  private after: number[] = []
  private head = 0
  /** Earliest time this index can still answer for. */
  private from: number
  private readonly startOffset: number

  constructor(startMs: number, startOffset: number, opts: Partial<CastTimeIndexOptions> = {}) {
    this.opts = { ...DEFAULTS, ...opts }
    this.from = startMs
    this.startOffset = startOffset
  }

  /** One frame written at `atMs`, the cast going from `bytesBefore` to `bytesAfter`. */
  record(atMs: number, bytesBefore: number, bytesAfter: number): void {
    const n = this.first.length
    if (n > this.head && atMs - this.first[n - 1] < this.opts.coalesceMs) {
      this.last[n - 1] = Math.max(this.last[n - 1], atMs)
      this.after[n - 1] = bytesAfter
    } else {
      this.first.push(atMs)
      this.last.push(atMs)
      this.before.push(bytesBefore)
      this.after.push(bytesAfter)
    }
    this.prune(atMs)
  }

  /** Bytes written by `atMs`, or null for a time this index cannot place: before
   *  the recording began, or older than what it keeps. */
  offsetAt(atMs: number, edge: CastEdge): number | null {
    if (!Number.isFinite(atMs) || atMs < this.from) return null
    // The last window that began at or before atMs.
    let lo = this.head
    let hi = this.first.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (this.first[mid] <= atMs) { found = mid; lo = mid + 1 } else hi = mid - 1
    }
    // Nothing written yet by atMs. Only possible while nothing has been pruned:
    // once a window is dropped, `from` is the first kept window's time.
    if (found < 0) return this.startOffset
    if (atMs >= this.last[found]) return this.after[found]
    return edge === 'start' ? this.before[found] : this.after[found]
  }

  private prune(nowMs: number): void {
    const { keepMs, maxWindows } = this.opts
    while (this.first.length - this.head > maxWindows || (this.first.length - this.head > 1 && nowMs - this.last[this.head] > keepMs)) {
      this.head++
      this.from = this.first[this.head]
    }
    if (this.head > 1024 && this.head * 2 > this.first.length) {
      this.first = this.first.slice(this.head)
      this.last = this.last.slice(this.head)
      this.before = this.before.slice(this.head)
      this.after = this.after.slice(this.head)
      this.head = 0
      this.from = this.first[0]
    }
  }
}
