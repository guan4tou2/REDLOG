import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import * as yaml from 'js-yaml'
import { DEFAULT_BROWSER } from './browser-defaults'
import { loadYamlDocument } from './yaml-document'
import { mkdirPrivate, writePrivateFileAtomic } from './private-fs'
import { ARCHIVE_MARKER, ProjectArchivedError } from './project-archive-marker'
import { CONFIG_INVALID_TAG } from './config-invalid'
import { LOCAL_TRAFFIC_RULES } from './scope-evaluator'
import { planScopeImport, readForeignScope, type RefusedRule, type ScopeFormat } from './scope-import'
import { readLegacyCapturePacks } from './optional-capture'
import type { DeliveryRule } from './delivery/rules'

export interface VpnAdapter {
  name: string
  pattern: string
  enabled: boolean
}

export const DEFAULT_VPN_ADAPTERS: VpnAdapter[] = [
  { name: 'WireGuard', pattern: 'wireguard|^wg\\d', enabled: true },
  { name: 'OpenVPN (tun/tap)', pattern: '^(tun|tap)\\d|openvpn', enabled: true },
  { name: 'Tailscale', pattern: 'tailscale', enabled: true },
  { name: 'NordVPN', pattern: 'nordlynx|nordvpn', enabled: true },
  { name: 'ProtonVPN', pattern: 'proton', enabled: true },
  { name: 'Cisco AnyConnect', pattern: 'cisco\\s*anyconnect', enabled: true },
  { name: 'Fortinet / FortiClient', pattern: 'fortinet|forticlient', enabled: true },
  { name: 'GlobalProtect', pattern: 'globalprotect', enabled: true },
  { name: 'Juniper / Pulse Secure', pattern: 'juniper|pulse\\s*secure', enabled: true },
  { name: 'IPSec', pattern: '^ipsec', enabled: true },
  { name: 'PPP', pattern: '^ppp', enabled: true },
  { name: 'macOS utun', pattern: '^utun', enabled: true },
]

export interface RedLogConfig {
  engagement: {
    id: string
    activeTarget?: string | null
  }
  operator: {
    id: string
    name: string
  }
  network: {
    /** whitelist — IPs confirmed OK to attack from (VPN/VPS exits) → SAFE */
    whitelist: string[]
    /** blacklist — your own fixed IPs; seeing one means identity leak → EXPOSED */
    blacklist: string[]
    checkInterval: number
    providers: string[]
    confirmations: number
    /** how to fetch the external IP: quiet DNS, HTTP echo, or DNS→HTTP fallback */
    ipMode: 'dns' | 'http' | 'auto'
    /** OPSEC air-gap. When true RedLog makes NO outbound network requests of
     *  its own: OpenTimestamps anchoring, NTP time-sync, the GitHub update
     *  check and the external-IP lookup are all suppressed. Capture and the
     *  local API (127.0.0.1) are unaffected. The chain still hashes + signs;
     *  it just is not anchored to a public calendar until you leave air-gap.
     *  Default false. Set it before an engagement that requires egress
     *  containment or must not be attributable by periodic third-party calls. */
    offline: boolean
    /** macOS gates the Wi-Fi SSID behind Location Services; opt in to request it
        so the HUD can show the real network name instead of a generic "Wi-Fi". */
    showWifiName: boolean
    vpnAdapters: VpnAdapter[]
  }
  scope: {
    /** Whether to raise a violation event + red badge when a command's target
     *  falls out of scope but shares a root domain with a scope target.
     *  Excluded targets always raise a violation regardless. Default: true. */
    warnOnViolation: boolean
    targets: string[]
    excludeTargets: string[]
    /** Personal/local hosts (IP, CIDR or *.domain). Matching rows outside
     *  the effective scope are hidden by default and dropped on export.
     *  Explicit scope exclusions take precedence over inclusion. */
    personalDomains: string[]
    /** The browser background hosts (core/own-browser-setup.ts) that RedLog
     *  itself added to `personalDomains`, so turning the filter off takes out
     *  those and never one the operator added. Absent: none. */
    backgroundRulesAdded?: string[]
    scopeFile: string | null
  }
  delivery?: { rules: DeliveryRule[] }
  screenshot: {
    /** JPEG quality for the screenshots the operator (or their agent) asks
     *  for. Ruling 7 (2026-11-12) removed timed capture and capture when a
     *  command ends: a file written before still carries `intervalSec`,
     *  `diffThreshold` and `captureOnCommand`. They load (deepMerge keeps a
     *  key the defaults do not have), are written back as they were, and
     *  nothing reads them. */
    quality: number
    /** Optional periodic capture (owner ruling 2026-12-25 §3, revising ruling
     *  7), off by default. Its own block with its own switch: an old file's
     *  top-level `intervalSec` above is still not read, so a project last
     *  saved before 2026-11-18 does not start capturing after an upgrade.
     *  Frames are marked `trigger: 'periodic'` and stay out of every export
     *  unless the operator picks one (`delivery/state.ts`). Not taken while
     *  recording is paused; `retention.screenshots` caps the store. */
    periodic: {
      enabled: boolean
      /** Seconds between frames; at least 10 (`PERIODIC_MIN_INTERVAL_SEC`). */
      intervalSec: number
      /** dHash bits a frame must differ by from the last stored periodic frame;
       *  0 stores every frame whose bytes changed. */
      diffThreshold: number
      /** C3.4: the unpicked periodic frames' own store budget, in bytes; past
       *  it the oldest go first. Absent is `PERIODIC_DEFAULT_MAX_BYTES` (lead
       *  decision on C3.4, the owner may change it), applied where it is read
       *  so a saved file does not gain the key; 0 is unbounded. Picked frames and every
       *  other screenshot are outside it; `retention.screenshots` still caps
       *  the whole store. */
      maxBytes?: number
    }
  }
  // `overlay` is gone: the HUD's settings are machine-wide now
  // (src/core/hud-prefs.ts). An old config.yaml may still carry the block; it
  // is read once to seed them and otherwise ignored.
  terminal: {
    /** Maximum physical cast-part bytes; capacity rotates, never stops capture.
     *  Store-wide cleanup lives under `retention.casts`. */
    maxCastBytes: number
  }
  browser: {
    binary: string
    /** browser-catalog id; '' = the first supported browser found. */
    choice?: string
    proxy: string
    cdpPort: number
    isolateProfile: boolean
    ignoreCertErrors: boolean
    startUrl: string
    extraArgs: string[]
  }
  httpCapture: {
    /** Port owned by RedLog's managed regular-mode mitmdump process. */
    port: number
    /** Address it binds. Loopback by default, so the proxy is reachable only
     *  from this machine. Widen it (a LAN address, or `0.0.0.0`) to point a
     *  victim VM, a phone, a container or a NAT'd WSL distro at the capture —
     *  and read the warning in Settings first: a proxy on the engagement
     *  network is reachable by anything else on it too. */
    listenHost: string
    routeTerminals: boolean
    /** The most bytes of one HTTP body the proxy keeps. A longer body is cut
     *  here and marked `truncated`, with its original size. 64 KiB to 10 MiB
     *  (the API accepts a 20 MiB event, and a binary body grows by a third as
     *  base64); 5 MiB by default (C3.2). Read by `captureLimits`. */
    maxBodyBytes?: number
    /** A request or response body of a binary type (image, audio, video,
     *  font, archive) at least this long is not kept. The event says so
     *  instead: `skipped: 'binary-type'`, with its type, size and SHA-256.
     *  0 keeps every body; otherwise 64 KiB up to the body cap. 1 MiB by
     *  default. Read by `captureLimits`. */
    skipBinaryMinBytes?: number
  }
  redaction: {
    allowlist: string[]
    denylist: string[]
    entropyThreshold: number
    minLength: number
  }
  /** v0.6.92 W-project: file-watcher (chokidar). Opt-in — file activity is
   *  noisy without a well-scoped watchPaths list. Emits `file_transfer`
   *  events with subtype `file_created/modified/deleted`. */
  fileWatcher?: {
    /** Absolute paths + globs; empty = disabled */
    watchPaths?: string[]
    /** Additional gitignore-style patterns on top of the built-in defaults
     *  (node_modules/, .git/, dist/, out/, build/, .DS_Store, *.swp, etc) */
    ignorePatterns?: string[]
  }
  /** v0.6.92 W-project: process-spawn monitor (macOS/Linux ps polling).
   *  Emits `process` events with subtype `process_spawn/process_exit`.
   *  Off by default; polling cadence is a CPU/coverage tradeoff. Windows
   *  is unsupported for now and emits a one-shot system advisory. */
  processMonitor?: {
    pollMs?: number
    ignoreCommands?: string[]
  }
  /** Connection-level network capture (DESIGN-core-and-capture.md §2.1).
   *  Polls the socket table for established connections; no payload, no root.
   *  Off by default — it is capture the operator opts into, and it shells out
   *  every pollMs. */
  connectionMonitor?: {
    pollMs?: number
  }
  /** Optional capture, one switch per source (core/optional-capture.ts): the
   *  file watcher, the connection monitor, the process monitor and the
   *  PowerShell Start-Transcript follower. Absent or false is off; all off by
   *  default.
   *
   *  The sections above hold each source's tuning only. Their own `enabled`
   *  keys were removed (Spec 035) and are not read, and neither are `packs` /
   *  `packMembers`, which `readConfig` converts once (#138 S1, 2026-12-22). */
  optionalCapture?: {
    fileWatcher?: boolean
    connectionMonitor?: boolean
    processMonitor?: boolean
    powershellTranscript?: boolean
  }
  /** Optional AI capture. Every tool needs its own installed integration,
   * explicit project directory permission and activation boundary. Empty
   * sources never authorize transcript access. */
  agentTailer?: {
    sources?: Partial<Record<import('./agent-capture-policy').AgentKind, import('./agent-capture-policy').AgentCaptureSourceConfig>>
    /** Off by default — thinking blocks are large and mostly meta. Turn on
     *  for engagements where the reasoning transcript is itself audit-
     *  relevant (e.g. AI-safety red-team, tool-use policy compliance). */
    emitThinking?: boolean
  }
  /** Loot detection (Spec 032). */
  loot?: {
    /** Rule ids (`listLootRules()`) not recorded as loot. A rule that is off
     *  still matches for masking — its values are redacted either way. Ships
     *  with the two noisiest built-ins off: `jwt` fires on every bearer header
     *  in HTTP traffic, `generic_api_key` on `password=` in help text and error
     *  messages. */
    disabledRules?: string[]
  }
  /** Every store's retention, one section (Spec 028). Two knobs, the same
   *  names everywhere they apply:
   *  - `keepDays` — age sweep on project open. `0` = keep forever (default for
   *    every store: RedLog is an evidence recorder, "recorded → kept").
   *  - `maxBytes` — size pressure on a file store. When over budget the
   *    coldest UNPINNED files go first; files of an in-scope target are pinned
   *    and never evicted (body-eviction.ts, retention.ts `sweepArtifactStore`).
   *    `0` = unbounded.
   *  For file stores the event row and its sha256 attestation always survive;
   *  only the file goes, with a `system.*_pruned` / `*_evicted` audit row per
   *  deletion. See docs/design/DESIGN-logged-tier-retention.md for the row tier. */
  retention?: {
    /** `.cast` terminal recordings (`casts/`). */
    casts?: { keepDays?: number; maxBytes?: number }
    /** Screenshot images (`screenshots/`). Capture cadence and quality are
     *  the separate `screenshot` section. */
    screenshots?: { keepDays?: number; maxBytes?: number }
    /** Captured HTTP request/response bodies (`http-bodies/`). */
    httpBodies?: { keepDays?: number; maxBytes?: number }
    /** Agent transcript sidecars (`agent-transcripts/`). Kept forever by
     *  default: pruning a sidecar whose source .jsonl still exists used to
     *  re-ingest every historical turn (v0.7.4 F2). */
    agentTranscripts?: { keepDays?: number }
    /** Row-level retention on the events_logged table. The design doc
     *  reserves `maxSizeGb` + `maxRowCount`
     *  ceilings for a follow-up; they are intentionally NOT declared here
     *  so an operator who sets them can't get a silent no-op. See design
     *  doc §7.1 for the second-pass shape. */
    loggedTier?: {
      /** Days to keep. `0` = keep forever (matches cast/screenshot
       *  convention). Default `0` (keep forever) since v0.15 (#91). */
      keepDays?: number
      /** Periodic sweep interval in hours. `0` disables the timer — the
       *  project-open sweep still runs. Default `24`. */
      sweepIntervalHours?: number
    }
  }
}

/** `screenshot.periodic.maxBytes` when the file has none: 1 GiB (C3.4). */
export const PERIODIC_DEFAULT_MAX_BYTES = 1024 * 1024 * 1024

/** The periodic frames' budget a value stands for: 0 is unbounded, a finite
 *  non-negative number is itself, and anything else (absent, negative, NaN,
 *  Infinity, not a number) is the 1 GiB default, never unbounded. */
export function periodicBudgetBytes(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : PERIODIC_DEFAULT_MAX_BYTES
}

export const DEFAULT_CONFIG: RedLogConfig = {
  engagement: {
    id: 'default',
    activeTarget: null
  },
  operator: {
    id: 'operator-1',
    name: 'Operator'
  },
  network: {
    whitelist: [],
    blacklist: [],
    checkInterval: 60,
    providers: [],
    confirmations: 3,
    ipMode: 'auto',
    offline: false,
    showWifiName: false,
    vpnAdapters: DEFAULT_VPN_ADAPTERS
  },
  scope: {
    warnOnViolation: true,
    targets: [],
    excludeTargets: [],
    personalDomains: [...LOCAL_TRAFFIC_RULES],
    scopeFile: null
  },
  screenshot: {
    quality: 85,
    periodic: { enabled: false, intervalSec: 60, diffThreshold: 5 }
  },
  terminal: {
    maxCastBytes: 50 * 1024 * 1024
  },
  browser: { ...DEFAULT_BROWSER, extraArgs: [] },
  httpCapture: {
    routeTerminals: false,
    // Not 8080: that is Burp Suite's default listener, and Burp is running on
    // most machines this product is installed on, so the old default
    // guaranteed a bind failure on first use. 6661 sits next to the RedLog
    // API's 6660. An operator who has already set a port keeps it.
    port: 6661,
    // maxBodyBytes and skipBinaryMinBytes are left out: a config that does
    // not set them gets captureLimits' defaults (core/capture-limits.ts), and
    // what saveConfig writes for one that never set them stays as it was.
    listenHost: '127.0.0.1'
  },
  redaction: {
    allowlist: [],
    denylist: [],
    entropyThreshold: 4.5,
    minLength: 20
  },
  fileWatcher: {
    watchPaths: [],
    ignorePatterns: []
  },
  processMonitor: {
    pollMs: 500,
    ignoreCommands: []
  },
  connectionMonitor: {
    pollMs: 2000
  },
  optionalCapture: {
    fileWatcher: false,
    connectionMonitor: false,
    processMonitor: false,
    powershellTranscript: false
  },
  agentTailer: {
    emitThinking: false
  },
  loot: {
    disabledRules: ['jwt', 'generic_api_key']
  },
  retention: {
    // v0.13.0→v0.15: default changed from 30 to 0 (keep forever) — #91.
    // 30d silently dropped traffic evidence; RedLog's positioning as an
    // evidence-chain tool means "recorded → kept" is the safe default.
    // Operators who need disk-pressure relief set keepDays in Settings.
    loggedTier: {
      keepDays: 0,
      sweepIntervalHours: 24
    },
    casts: { keepDays: 0, maxBytes: 0 },
    screenshots: { keepDays: 0, maxBytes: 0 },
    httpBodies: { keepDays: 0, maxBytes: 0 },
    agentTranscripts: { keepDays: 0 }
  }
}

function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const result = { ...target }
  for (const key of Object.keys(source)) {
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key]) && target[key] && typeof target[key] === 'object') {
      result[key] = deepMerge(target[key] as Record<string, unknown>, source[key] as Record<string, unknown>)
    } else if (source[key] !== undefined) {
      result[key] = source[key]
    }
  }
  return result
}

/** The config a new project starts with: the loaded defaults, the engagement
 *  id seeded from the project, and what the create card sent. Sections are
 *  merged field by field; `scope.personalDomains` is ADDED to the defaults
 *  (loopback, localhost) rather than replacing them, so the card can send the
 *  operator's own IP in the same call (Spec 037). */
export function mergeInitialConfig(config: RedLogConfig, projectId: string, initial?: Partial<RedLogConfig>): RedLogConfig {
  const personal = [...(config.scope.personalDomains ?? [])]
  for (const d of initial?.scope?.personalDomains ?? []) if (!personal.includes(d)) personal.push(d)
  return {
    ...config,
    // The id is always the project's own. A caller-supplied one gave two
    // projects the same engagement id, which every event row and the spool's
    // attribution boundary rely on being distinct.
    engagement: { ...config.engagement, ...initial?.engagement, id: projectId },
    operator: { ...config.operator, ...initial?.operator },
    network: { ...config.network, ...initial?.network },
    scope: { ...config.scope, ...initial?.scope, personalDomains: personal },
    screenshot: { ...config.screenshot, ...initial?.screenshot }
  }
}

/** A copy of the defaults nobody else holds. A loaded config is its caller's
 *  to change (targetContext:set assigns `engagement.activeTarget` and saves),
 *  so it must never be, or contain, DEFAULT_CONFIG's own objects: a shallow
 *  copy, or a section the file leaves unset, would carry that change into
 *  every later load in the process. */
const defaults = (): RedLogConfig => structuredClone(DEFAULT_CONFIG)

/** The engagement every project shared before it had one of its own: the
 *  defaults' id, written into projects created before 2026-09-06 and into any
 *  project opened once with no config.yaml. It is never a new row's
 *  engagement (Spec 071 FR-007); rows already stored under it keep it. */
export const SHARED_DEFAULT_ENGAGEMENT = 'default'

/** A config that names no engagement of its own — none, an empty one, or the
 *  shared `default` — is the project's: its directory's name, which is the
 *  project id (project-manager.ts createProject). Two such projects used to
 *  be one engagement, and the handoff spool attributes files by it. */
function withProjectEngagement(config: RedLogConfig, projectDir: string): RedLogConfig {
  const id = config.engagement?.id as unknown
  if (id == null || id === '' || id === SHARED_DEFAULT_ENGAGEMENT) {
    config.engagement = { ...config.engagement, id: path.basename(path.resolve(projectDir)) }
  }
  return config
}

/** What is on disk, in the three cases a caller has to tell apart.
 *
 *  `absent` is a project that has never been opened: the defaults ARE its
 *  config. `invalid` is a file that is there and cannot be used — a typo, a
 *  merge marker, a list or a scalar at the top, an empty file, something that
 *  is not a file. Its defaults are not its settings (operator `operator-1`, no
 *  scope, offline off, and possibly another engagement than the file names),
 *  so nothing may be read from it, and above all nothing may be written over
 *  it. */
export type ConfigRead =
  | { kind: 'absent'; config: RedLogConfig }
  | { kind: 'ok'; config: RedLogConfig }
  | { kind: 'invalid'; file: string; reason: string }

/** Thrown by `loadConfig` for an `invalid` file. The message carries the tag
 *  the renderer recognises after IPC (core/config-invalid.ts), the file, and a
 *  short reason. */
export class ConfigInvalidError extends Error {
  constructor(readonly file: string, readonly reason: string) {
    super(`${CONFIG_INVALID_TAG} ${file}: ${reason}`)
    this.name = 'ConfigInvalidError'
  }
}

function parseFailure(e: unknown): string {
  if (e instanceof yaml.YAMLException) {
    const line = typeof e.mark?.line === 'number' ? ` (line ${e.mark.line + 1})` : ''
    return `not valid YAML: ${e.reason || 'parse error'}${line}`
  }
  return 'not valid YAML'
}

/** Whether a capture pack's bundled plugin was disabled on this computer: the
 *  third of the three conditions under which a project file from before
 *  2026-12-22 recorded a source (core/optional-capture.ts). The answer is in
 *  ~/.redlog/plugins/state.json, which this module does not read itself: the
 *  renderer reaches this file for DEFAULT_CONFIG, and every Node-importing
 *  file that comes along with it is counted (test/kinds/registry-pure.test.ts).
 *  The main process hands the reader over when it loads
 *  (main/config-store.ts). Until it has, every pack counts as disabled, so a
 *  legacy file read without it starts nothing. */
let legacyPackPluginDisabled: (pluginId: string) => boolean = () => true

export function setLegacyPackPluginState(isDisabled: (pluginId: string) => boolean): void {
  legacyPackPluginDisabled = isDisabled
}

export function readConfig(projectDir: string): ConfigRead {
  const file = path.join(projectDir, 'config.yaml')
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf-8')
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') return { kind: 'absent', config: withProjectEngagement(defaults(), projectDir) }
    return { kind: 'invalid', file, reason: `cannot be read (${code ?? 'unknown error'})` }
  }
  let parsed: unknown
  try { parsed = loadYamlDocument(raw) } catch (e) { return { kind: 'invalid', file, reason: parseFailure(e) } }
  // An empty file is not "no settings": a save cut off after the truncate
  // leaves exactly this, and its defaults would rebind the engagement id.
  if (parsed === null || parsed === undefined) return { kind: 'invalid', file, reason: 'empty, not a mapping' }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'invalid', file, reason: `not a mapping (a ${Array.isArray(parsed) ? 'list' : typeof parsed})` }
  }
  // A file from before the capture packs were removed is read as the switches
  // that record what it recorded; the next save writes those and not the old
  // keys. The plugin state is this computer's: a pack disabled here did not run.
  const current = readLegacyCapturePacks(parsed as Record<string, unknown>, legacyPackPluginDisabled)
  const merged = deepMerge(defaults() as unknown as Record<string, unknown>, current) as unknown as RedLogConfig
  return { kind: 'ok', config: withProjectEngagement(merged, projectDir) }
}

/** The config, or the defaults when there is no file. Throws
 *  `ConfigInvalidError` for a file that is there and unusable — it used to
 *  return the defaults, which the open then wrote over the file and every
 *  caller acted on as if they were the operator's settings.
 *
 *  Each caller still reads the file itself; one config view for the open
 *  project is Spec 073. */
export function loadConfig(projectDir: string): RedLogConfig {
  const read = readConfig(projectDir)
  if (read.kind === 'invalid') throw new ConfigInvalidError(read.file, read.reason)
  return read.config
}

/** The config a project open binds to, written back so the file carries every
 *  current section. Called before the open project is closed: a file that
 *  cannot be used throws here with nothing written and nothing stopped. */
export function prepareOpenConfig(projectDir: string): RedLogConfig {
  const config = loadConfig(projectDir)
  saveConfig(projectDir, config)
  return config
}

/** The config of an archived project's read-only session (Spec 073 FR-032):
 *  parsed with the same refusal of an unusable file, and never saved. */
export function prepareReadOnlyConfig(projectDir: string): RedLogConfig {
  return loadConfig(projectDir)
}

/** The config of a bundle view (#315 R5): RedLog's defaults, made here and
 *  never read from a file, so nothing the bundle says configures anything.
 *  The engagement id is the one the view's own rows carry (viewEngagement,
 *  B2b), so the app's reads, which filter by it, show them; the view's
 *  database handle is read-only, so the id is never written to a row. */
export function viewConfig(engagementId: string): RedLogConfig {
  const config = defaults()
  config.engagement = { ...config.engagement, id: engagementId }
  return config
}

/** Whose project a folder is and who writes in it, read the way an open reads
 *  them (Spec 073 FR-039: a restore refuses an engagement already on this
 *  machine, and checks the operator's signing key). Throws like loadConfig. */
export function readProjectIdentity(projectDir: string): { engagementId: string; operatorId: string } {
  const config = loadConfig(projectDir)
  return { engagementId: config.engagement.id, operatorId: config.operator.id }
}

/** Writes the file and returns its revision (see `readConfigRevision`). */
export function saveConfig(projectDir: string, config: RedLogConfig): string {
  // Spec 073 FR-032: an archived project's settings are not written, by the
  // settings page, a profile import or an open.
  if (fs.existsSync(path.join(projectDir, ARCHIVE_MARKER))) throw new ProjectArchivedError('writing config.yaml')
  mkdirPrivate(projectDir)
  const configPath = path.join(projectDir, 'config.yaml')
  // Whole or not at all, owner-only like the database beside it (scope,
  // operator and integration settings): a write cut off in place is how an
  // unparseable config.yaml appears in the first place.
  const text = yaml.dump(config, { lineWidth: 120 })
  writePrivateFileAtomic(configPath, text)
  return revisionOf(text)
}

/** The delivery view owns only its policy section and the effective scope.
 * Other project settings stay with their current consumers. */
export function readProjectDeliverySettings(projectDir: string): Pick<RedLogConfig, 'delivery'> & { scope: ScopeInForce } {
  const config = loadConfig(projectDir)
  return { delivery: config.delivery, scope: snapshotScope(config) }
}

/** Only the delivery section changes. Read the current file here so saving a
 * rule cannot restore another setting from the export preview's snapshot. */
export function writeProjectDeliveryRules(projectDir: string, rules: DeliveryRule[]): void {
  const config = loadConfig(projectDir)
  saveConfig(projectDir, { ...config, delivery: { rules } })
}

const revisionOf = (text: string): string => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)

/** A content hash of config.yaml as it is on disk: it moves with every write
 *  that changes the file, by any writer — including a hand edit or an older
 *  code path that knows nothing about revisions, which a counter kept by the
 *  saver would miss. A missing file has the revision of an empty one. */
export function readConfigRevision(projectDir: string): string {
  try { return revisionOf(fs.readFileSync(path.join(projectDir, 'config.yaml'), 'utf-8')) } catch { return revisionOf('') }
}

/** The scope actually in force, as one value.
 *
 *  `config.scope.targets` is not it: a project can point at a Burp or ZAP scope
 *  FILE, and what the policy sees is the concatenation. That merge used to be
 *  written out by hand at three call sites in main, which meant three chances
 *  for "the scope" to mean three different things — and the recompute needs a
 *  single answer, because it hashes this to decide whether the boundary moved
 *  at all.
 *
 *  The file's sha256 is carried separately because the path alone cannot say
 *  whether the boundary changed: an operator editing the file on disk moves the
 *  scope without touching the config. */
export interface ScopeInForce {
  targets: string[]
  excludeTargets: string[]
  personalDomains: string[]
  scopeFile: string | null
  scopeFileState: 'none' | 'ok' | 'unreadable' | 'invalid'
  scopeFileSha256: string | null
  scopeFileEntries: number
}

/** The one rule for "how many boundaries is this": the config list, then the
 *  scope file's entries that are not already in it. `snapshotScope` and
 *  `readProjectScope` both go through here, so the project picker's count and
 *  the scope the policy enforces cannot drift apart. */
function appendUnique(into: string[], extra: readonly string[]): void {
  for (const t of extra) if (!into.includes(t)) into.push(t)
}

export function snapshotScope(config: RedLogConfig): ScopeInForce {
  const targets = [...(config.scope?.targets ?? [])]
  let scopeFileSha256: string | null = null
  let scopeFileEntries = 0
  const scopeFile = config.scope?.scopeFile || null
  let scopeFileState: ScopeInForce['scopeFileState'] = 'none'
  if (scopeFile) {
    const read = readScopeFile(scopeFile)
    scopeFileState = read.ok ? 'ok' : read.reason
    if (read.ok && read.entries.length > 0) {
      // Deduped, order preserved: an entry present in both the config list and
      // the file is one boundary, not two, and a stable order keeps the hash
      // stable across restarts.
      scopeFileEntries = read.entries.length
      appendUnique(targets, read.entries)
      scopeFileSha256 = crypto.createHash('sha256').update(read.entries.join('\n')).digest('hex')
    }
  }
  return {
    targets,
    excludeTargets: [...(config.scope?.excludeTargets ?? [])],
    personalDomains: [...(config.scope?.personalDomains ?? [])],
    scopeFile,
    scopeFileState,
    scopeFileSha256,
    scopeFileEntries
  }
}

/** A file we could not read may put local traffic in scope. Keep explicit
 *  personal rules active and suspend the built-in local traffic rules. */
export function personalDomainsForScope(scope: ScopeInForce): string[] {
  if (scope.scopeFileState === 'none' || scope.scopeFileState === 'ok') return scope.personalDomains
  return scope.personalDomains.filter(rule => !LOCAL_TRAFFIC_RULES.includes(rule))
}

/** What a Burp or Caido scope file holds that the scope file does not apply
 *  (#176): its include rules with no exact RedLog entry, and its exclusion
 *  rules, since the scope file is the targets. Shown beside the file so a
 *  project is never narrowed without saying which rules. */
export interface ScopeFileDropped {
  format: ScopeFormat
  /** Include rules not applied, with the reason. */
  refused: RefusedRule[]
  /** Exclusion rules in the file; none is applied. */
  excludes: number
  /** Rules past MAX_RULES, not read. */
  unread: number
  /** A Caido file with several presets: none is applied. */
  presets?: number
}

export type ScopeFileRead =
  | { ok: true; entries: string[]; dropped?: ScopeFileDropped }
  /** `unreadable`: missing or no permission. `invalid`: JSON that does not parse. */
  | { ok: false; reason: 'unreadable' | 'invalid' }

/** Reads the scope file and distinguishes a failed read from an empty file. */
export function readScopeFile(scopeFilePath: string): ScopeFileRead {
  let raw: string
  try { raw = fs.readFileSync(scopeFilePath, 'utf-8') } catch { return { ok: false, reason: 'unreadable' } }
  const ext = path.extname(scopeFilePath).toLowerCase()
  if (ext === '.json') {
    let data: unknown
    try { data = JSON.parse(raw) } catch { return { ok: false, reason: 'invalid' } }
    // A Burp file's rules are regexes, and its scope is an object of include
    // and exclude lists; the old reader took it for a list and turned
    // `^.*\.example\.com$` into `*\.example\.com$`, which matches nothing.
    // core/scope-import spells each rule as an entry or leaves it out. The
    // scope file is the targets, so it is the include list (#175, #176).
    const foreign = readForeignScope(data)
    if (foreign) {
      if (!foreign.ok) return { ok: true, entries: [], dropped: { format: 'caido', refused: [], excludes: 0, unread: 0, presets: foreign.failure.count } }
      const plan = planScopeImport(foreign.scope, { targets: [], excludeTargets: [] })
      const refused = plan.refused.filter((r) => r.list === 'include')
      const excludes = plan.addExcludes.length + plan.refused.length - refused.length
      const dropped = refused.length + excludes + plan.unread > 0 ? { format: plan.format, refused, excludes, unread: plan.unread } : undefined
      return { ok: true, entries: plan.addTargets, ...(dropped ? { dropped } : {}) }
    }
    if (Array.isArray(data)) return { ok: true, entries: data.filter((x: unknown): x is string => typeof x === 'string') }
    return { ok: true, entries: [] }
  }
  return { ok: true, entries: raw.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) }
}

/** What a new project may take from an earlier one (#175): the exclusions and
 *  the operator's own domains, which tend to stay the same from one
 *  engagement to the next. Never the targets — those are the engagement.
 *  The default personal domains are left out: every project has them. Null
 *  when there is nothing to take or the config cannot be read. Read only. */
export interface InheritableScope { excludeTargets: string[]; personalDomains: string[] }

export function readInheritableScope(projectDir: string): InheritableScope | null {
  let parsed: unknown
  try { parsed = loadYamlDocument(fs.readFileSync(path.join(projectDir, 'config.yaml'), 'utf-8')) } catch { return null }
  const scope = (parsed as { scope?: unknown } | null)?.scope
  if (typeof scope !== 'object' || scope === null || Array.isArray(scope)) return null
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const { excludeTargets, personalDomains } = scope as { excludeTargets?: unknown; personalDomains?: unknown }
  const out = {
    excludeTargets: strings(excludeTargets),
    personalDomains: strings(personalDomains).filter((d) => !LOCAL_TRAFFIC_RULES.includes(d))
  }
  return out.excludeTargets.length + out.personalDomains.length > 0 ? out : null
}

/** What the project picker may say about a project's scope without opening it.
 *  `unknown` is a first-class answer: it means the scope could not be read
 *  (corrupt config.yaml, unreadable or invalid scope file), which is NOT the
 *  same as `unset`. Any one failure makes the whole answer `unknown` — a count
 *  from the part that did read would look like a total. */
export type ProjectScopeSummary =
  | { state: 'set'; count: number }
  | { state: 'unset' }
  | { state: 'unknown' }

/** Read-only summary for the project picker. Reads only the scope fields and
 *  handles malformed config without throwing. Writes nothing, opens no database. */
export function readProjectScope(projectDir: string): ProjectScopeSummary {
  let raw: string
  try {
    raw = fs.readFileSync(path.join(projectDir, 'config.yaml'), 'utf-8')
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? { state: 'unset' } : { state: 'unknown' }
  }
  let parsed: unknown
  try { parsed = loadYamlDocument(raw) } catch { return { state: 'unknown' } }
  if (parsed === undefined || parsed === null) return { state: 'unset' }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) return { state: 'unknown' }
  const scope = (parsed as { scope?: unknown }).scope
  if (scope === undefined || scope === null) return { state: 'unset' }
  if (typeof scope !== 'object' || Array.isArray(scope)) return { state: 'unknown' }
  const { targets, scopeFile } = scope as { targets?: unknown; scopeFile?: unknown }
  if (targets !== undefined && targets !== null && !Array.isArray(targets)) return { state: 'unknown' }
  const merged = ((targets as unknown[] | undefined) ?? []).filter((t): t is string => typeof t === 'string')
  if (typeof scopeFile === 'string' && scopeFile) {
    const file = readScopeFile(scopeFile)
    if (!file.ok) return { state: 'unknown' }
    appendUnique(merged, file.entries)
  }
  return merged.length > 0 ? { state: 'set', count: merged.length } : { state: 'unset' }
}
