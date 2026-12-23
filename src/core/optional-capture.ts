// Optional capture sources. What RedLog records by default is built in — shell
// hooks, HTTP(S) through the managed proxy, redlog-session, the built-in
// terminal. These four are off until the project turns them on, each with one
// switch of its own: `optionalCapture.<source>`. Absent or false is off.
//
// Spec 035 grouped them into two bundled "packs", so a source ran only when
// its pack's plugin was active, the pack switch was on and its member switch
// was not off. The owner removed that layer on 2026-12-22 (#138 S1): the code
// of these sources was always in core, and three switches for one source
// bound a quiet one (the file watcher) to two noisy ones.
//
// Pure, no Node imports: the renderer reads the same rule.

/** In the order the capture runtime applies them. */
export const OPTIONAL_CAPTURE_SOURCES = ['fileWatcher', 'connectionMonitor', 'processMonitor', 'powershellTranscript'] as const

export type OptionalCaptureSource = (typeof OPTIONAL_CAPTURE_SOURCES)[number]

export interface OptionalCaptureConfig {
  optionalCapture?: Partial<Record<OptionalCaptureSource, boolean>>
}

/** Whether the project records this source. Nothing defaults one on. */
export function isOptionalCaptureOn(config: OptionalCaptureConfig, source: OptionalCaptureSource): boolean {
  return config.optionalCapture?.[source] === true
}

// ─── Project files written before 2026-12-22 ────────────────────────────────

/** The two packs as they were declared, kept only to read old project files. */
const LEGACY_PACKS: ReadonlyArray<{ pack: string; pluginId: string; members: readonly OptionalCaptureSource[] }> = [
  { pack: 'hostMonitors', pluginId: 'pack-host-monitors', members: ['processMonitor', 'connectionMonitor', 'fileWatcher'] },
  { pack: 'windowsOutput', pluginId: 'pack-windows-output', members: ['powershellTranscript'] }
]

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A parsed config.yaml with `packs` / `packMembers` replaced by the
 *  `optionalCapture` switches that record exactly what those keys recorded.
 *
 *  A source is on when all three of the old conditions held: its pack was
 *  `true`, its member switch was not `false` (an absent member switch meant
 *  on), and the pack's bundled plugin had not been disabled on this computer
 *  (`pluginDisabled`, from ~/.redlog/plugins/state.json). Anything else is off:
 *  an upgrade must never start a source that was not running before it.
 *
 *  A file that still has either old key was last written by a build that read
 *  them, so they decide every switch and an `optionalCapture` beside them is
 *  not read: it is what a newer build wrote before the older one took over.
 *  A file with neither old key is returned as it is. */
export function readLegacyCapturePacks(
  parsed: Record<string, unknown>,
  pluginDisabled: (pluginId: string) => boolean
): Record<string, unknown> {
  if (!('packs' in parsed) && !('packMembers' in parsed)) return parsed
  const { packs, packMembers, ...rest } = parsed
  const packOn = isRecord(packs) ? packs : {}
  const memberOn = isRecord(packMembers) ? packMembers : {}
  const optionalCapture: Record<string, boolean> = {}
  for (const { pack, pluginId, members } of LEGACY_PACKS) {
    // Asked only for a pack that was switched on: a project that never used
    // one does not read the plugin state at all.
    const ran = packOn[pack] === true && !pluginDisabled(pluginId)
    for (const member of members) optionalCapture[member] = ran && memberOn[member] !== false
  }
  return { ...rest, optionalCapture }
}
