import { existsSync, statSync } from 'fs'
import path from 'path'
import picomatch from 'picomatch'
import { ingestEvent } from '../../core/ingest'
import { eventBus } from '../../core/event-bus'
import { noteDbError } from '../../core/capture-health'
import type { ProjectIdentity } from '../../core/project-runtime'
import { GAP_CONTRACT, gapErrorCode } from '../../core/gap-contract'

// ─────────────────────────────────────────────────────────────────────────────
// File watcher (v0.6.92)
//
// Opt-in producer for the `file_transfer` lane. When enabled, walks the
// configured `watchPaths` with chokidar and emits an event for each
// create / modify / delete event.
//
// Off by default because file activity in `/`, `~/`, or a large working tree
// is noisy — the operator has to explicitly narrow the scope. Sensible
// gitignore-style defaults are added to any user-supplied ignore list so
// `node_modules/`, `.git/`, `dist/` don't drown the timeline the moment the
// operator enables it on a source tree.
// ─────────────────────────────────────────────────────────────────────────────

// chokidar's namespace has `.watch`, and so does its default export.
// Loaded lazily so tests that don't import this file don't pay the require
// cost, and so a `chokidar-not-installed` scenario surfaces a friendly error
// at start-time rather than at import-time.
type ChokidarWatcher = {
  on: (event: string, cb: (path: string, stats?: unknown) => void) => ChokidarWatcher
  close: () => Promise<void>
}
type ChokidarNS = {
  watch: (paths: string | string[], opts: Record<string, unknown>) => ChokidarWatcher
}
let chokidarNS: ChokidarNS | null = null
async function loadChokidar(): Promise<ChokidarNS | null> {
  if (chokidarNS) return chokidarNS
  try { chokidarNS = (await import('chokidar')) as unknown as ChokidarNS } catch { return null }
  return chokidarNS
}

export interface FileWatcherConfig {
  enabled: boolean
  watchPaths?: string[]
  ignorePatterns?: string[]
  /** Held by reference and read when an event is written, so an operator
   *  change made while the project stays open reaches the next event. */
  identity?: Readonly<ProjectIdentity>
}

const DEFAULT_IGNORES = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/out/**',
  '**/build/**',
  '**/.DS_Store',
  '**/*.swp',
  '**/*.swo',
  '**/*.tmp',
  '**/.#*',
  '**/.redlog/**',
]

// chokidar stopped reading globs in 4.0: a path is a path, and `ignored` takes
// a function. Both settings still accept patterns, so the matching is done
// here, with the matcher chokidar 3 used and the option it passed (`dot`), so
// a pattern means what it meant before.
const posix = (p: string): string => p.split(path.sep).join('/')

function globMatcher(patterns: string[]): (p: string) => boolean {
  const match = picomatch(patterns.map(posix), { dot: true })
  return (p) => match(posix(p))
}

// What makes a watch path a pattern: `*`, a `[…]` class or a `{…}` list. Not a
// parenthesis and not a lone `?`: chokidar 3 read `C:\Program Files (x86)\x`
// as a plain path, and so does this.
const WILDCARD = /\*|\[[^\]]*\]|\{[^}]*\}/

function within(root: string, p: string): boolean {
  const rel = path.relative(root, p)
  return rel === '' || !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
}

/** What to hand chokidar, and which of its notifications to keep. A plain path
 *  is watched whole, and a path that exists is always plain. A pattern is
 *  watched from the directory in front of its first wildcard, and only what
 *  the rest of it matches below that directory is recorded — so nothing in the
 *  directory's own name is ever read as pattern syntax. */
function planWatch(entries: string[]): { roots: string[]; admits: (p: string) => boolean } {
  const roots: string[] = []
  const filters: Array<(p: string) => boolean> = []
  let patterns = 0
  for (const entry of entries) {
    const resolved = path.resolve(entry)
    if (existsSync(entry) || !WILDCARD.test(entry)) {
      roots.push(entry)
      filters.push((p) => within(resolved, p))
      continue
    }
    const root = path.parse(resolved).root
    const parts = resolved.slice(root.length).split(path.sep)
    const first = parts.findIndex((part) => WILDCARD.test(part))
    const base = path.join(root, ...parts.slice(0, first))
    const match = picomatch(parts.slice(first).join('/'), { dot: true })
    patterns++
    roots.push(base)
    filters.push((p) => within(base, p) && match(posix(path.relative(base, p))))
  }
  if (patterns === 0) return { roots, admits: () => true }
  return { roots, admits: (p) => filters.some((admit) => admit(p)) }
}

let cfg: FileWatcherConfig = { enabled: false }
let watcher: ChokidarWatcher | null = null
// Bumped by every stop, and so by every restart. The restart awaits the
// chokidar import before it creates a watcher, and config:save and project
// open configure this twice in one synchronous run: without the check, both
// restarts created a watcher, the first leaked, and it kept emitting — twice
// per change while the pack was on, and on after it was turned off.
// Also the open episode of a watcher that is down (#4), and its retry. One
// object, so the module holds no more project state than before.
type Reason = 'failed' | 'unavailable'
// `retryDelay` starts at RETRY_FIRST_MS, declared below with the rest of #4.
interface WatcherState {
  generation: number
  down: { since: number; reason: Reason; identity: { engagementId: string; operatorId: string } } | null
  retryTimer: ReturnType<typeof setTimeout> | null
  retryDelay: number
}
// `let`, not `const`, so the module-state gate counts it as the project state it is.
let state: WatcherState = { generation: 0, down: null, retryTimer: null, retryDelay: 2_000 }

// A failed watcher is a gap, not silence (docs/domain/SPEC-capture-source-
// lifecycle.md "Not recording is recorded"). chokidar's 'error' was ignored on
// the guess that the watcher recovers by itself; nothing then said whether it
// had. Now the first error of an episode writes `capture_source_down`, the
// watcher is rebuilt with a growing delay, and the first rebuild that reaches
// 'ready' writes `capture_source_up`. One pair per episode, however many
// errors came in between.
const SOURCE = 'file-watcher'
const RETRY_FIRST_MS = 2_000
const RETRY_MAX_MS = 60_000

function recordSource(subtype: 'capture_source_down' | 'capture_source_up', data: Record<string, unknown>,
  identity: { engagementId: string; operatorId: string }): void {
  try {
    // The gap contract's shape: always exported, so never a path or a message.
    ingestEvent('system', { subtype, gap_contract: GAP_CONTRACT, source: SOURCE, ...data }, identity)
  } catch (e) {
    noteDbError('file-watcher', e)
  }
}

function markDown(reason: Reason, error: unknown): void {
  const identity = cfg.identity
  if (state.down || !identity?.engagementId || !identity.operatorId) return
  const ids = { engagementId: identity.engagementId, operatorId: identity.operatorId }
  state.down = { since: Date.now(), reason, identity: ids }
  recordSource('capture_source_down', {
    reason, intentional: false, error: gapErrorCode(error), watch_paths: (cfg.watchPaths ?? []).filter(Boolean).length
  }, ids)
}

/** Ends an open episode: recovered, or turned off / moved to another project
 *  while it was down. Written under the identity it started in. */
function markUp(why: 'recovered' | 'stopped'): void {
  if (!state.down) return
  const { since, reason, identity } = state.down
  state.down = null
  recordSource('capture_source_up', { reason, why, down_since: since }, identity)
}

function scheduleRetry(run: number): void {
  if (state.retryTimer || run !== state.generation) return
  const delay = state.retryDelay
  state.retryDelay = Math.min(state.retryDelay * 2, RETRY_MAX_MS)
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null
    if (run === state.generation && cfg.enabled) void restartFileWatcher(true)
  }, delay)
  state.retryTimer.unref?.()
}

export function configureFileWatcher(next: Partial<FileWatcherConfig>): Promise<void> {
  cfg = { ...cfg, ...next }
  return restartFileWatcher()
}

export function stopFileWatcher(): void {
  closeWatcher()
  // Off, or another project: an open episode ends here, in its own project.
  markUp('stopped')
  state.retryDelay = RETRY_FIRST_MS
}

function closeWatcher(): void {
  state.generation++
  if (state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = null }
  if (watcher) {
    watcher.close().catch(() => {})
    watcher = null
  }
}

/** `retry`: a rebuild after an error keeps the episode open until it is ready. */
async function restartFileWatcher(retry = false): Promise<void> {
  if (retry) closeWatcher()
  else stopFileWatcher()
  const run = state.generation
  if (!cfg.enabled) return
  if (!cfg.identity?.engagementId || !cfg.identity.operatorId) return
  const paths = (cfg.watchPaths ?? []).filter(Boolean)
  if (paths.length === 0) return  // nothing configured — silent no-op
  const chok = await loadChokidar()
  // A newer restart or a stop ran while chokidar loaded, and it owns the
  // watcher now — including when it turned the pack off.
  if (run !== state.generation || !cfg.enabled) return
  if (!chok) {
    console.warn('[file-watcher] chokidar not installed; skipping')
    markDown('unavailable', { code: 'MODULE_NOT_FOUND' })
    return
  }
  const ignored = globMatcher([...DEFAULT_IGNORES, ...(cfg.ignorePatterns ?? [])])
  const plan = planWatch(paths)
  const record: typeof emit = (p, subtype, isDir) => { if (plan.admits(p)) emit(p, subtype, isDir) }
  try {
    watcher = chok.watch(plan.roots, {
      ignored,
      persistent: true,
      ignoreInitial: true,          // don't emit for the tree that already exists
      followSymlinks: false,
      // awaitWriteFinish coalesces the "many partial writes → one save" case
      // an editor produces. 500ms matches the debounce window we advertise.
      awaitWriteFinish: {
        stabilityThreshold: 500,
        pollInterval: 100
      },
      // Depth limit stops a runaway watch on the whole home dir from
      // scanning every git repo. 8 covers most sensible workflow paths.
      depth: 8
    })
    watcher.on('add', (p) => record(p, 'file_created'))
    watcher.on('change', (p) => record(p, 'file_modified'))
    watcher.on('unlink', (p) => record(p, 'file_deleted'))
    watcher.on('addDir', (p) => record(p, 'file_created', true))
    watcher.on('unlinkDir', (p) => record(p, 'file_deleted', true))
    let ready = false
    watcher.on('error', (error) => {
      // Before 'ready' the catch below handles it.
      if (!ready || run !== state.generation) return
      console.error('[file-watcher] watcher error:', error)
      markDown('failed', error)
      scheduleRetry(run)
    })
    await new Promise<void>((resolve, reject) => {
      watcher?.on('ready', () => { ready = true; resolve() })
      watcher?.on('error', (error) => { if (!ready) reject(error) })
    })
    if (run !== state.generation) return
    state.retryDelay = RETRY_FIRST_MS
    markUp('recovered')
  } catch (e) {
    console.error('[file-watcher] failed to start:', e)
    // Only this run's watcher: a newer one may have replaced it while this
    // one waited for 'ready'.
    if (run !== state.generation) return
    watcher = null
    markDown('failed', e)
    scheduleRetry(run)
  }
}

function emit(absPath: string, subtype: 'file_created' | 'file_modified' | 'file_deleted', isDir = false): void {
  // Off is checked here too, so no watcher can record after the pack is off.
  if (!cfg.enabled || eventBus.paused) return
  const identity = cfg.identity
  if (!identity?.engagementId || !identity.operatorId) return
  let size: number | undefined
  let mtime: number | undefined
  if (subtype !== 'file_deleted') {
    try {
      const s = statSync(absPath)
      size = s.size
      mtime = s.mtimeMs
    } catch { /* just deleted between event + stat */ }
  }
  try {
    ingestEvent('file_transfer', {
      subtype,
      path: absPath,
      size,
      mtime,
      is_dir: isDir || undefined,
      source: 'file-watcher'
    }, { engagementId: identity.engagementId, operatorId: identity.operatorId })
  } catch (e) {
    noteDbError('file-watcher', e)
  }
}

// Test seam — the pid-diff-style unit tests use this to inspect state
// without spinning up an actual watcher.
export function _getWatcherStateForTests(): { enabled: boolean; watching: boolean; watchPaths?: string[] } {
  return { enabled: cfg.enabled, watching: watcher !== null, watchPaths: cfg.watchPaths }
}
