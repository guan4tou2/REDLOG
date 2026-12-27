// C2.2 (MASTER-BACKLOG, decision 2026-12-25 §5): the 17 timeline lanes and
// the capture sources behind them, in three tiers, so the capture settings say
// what to turn on first.
//
// A tier describes and groups. It never decides what is recorded: no tier
// drops, filters, delays or hides an event, and a lane in any tier shows
// everything its sources wrote. The switches stay where they are.

import type { LaneId } from './kinds/types'

/** `core`: the record a test needs; on from the start, or one click.
 *  `situational`: turned on when this engagement needs it.
 *  `advanced`: high volume or a second process; on only on purpose. */
export type CaptureTier = 'core' | 'situational' | 'advanced'

export const CAPTURE_TIERS: readonly CaptureTier[] = ['core', 'situational', 'advanced']

/** Every lane in exactly one tier, with the label the timeline gives it
 *  (the same key as LANE_DEFS, kept here so the renderer does not load the
 *  kind registry; a test holds the two together). The Network lane
 *  (`scanner`) is core because HTTP capture's requests and responses land in
 *  it; the connection monitor also writes there, and that source is advanced. */
export const LANE_TIER: Readonly<Record<LaneId, { tier: CaptureTier; labelKey: string }>> = {
  shell: { tier: 'core', labelKey: 'timeline.shell' },
  agent: { tier: 'core', labelKey: 'timeline.agent' },
  http_navigation: { tier: 'core', labelKey: 'timeline.http' },
  scanner: { tier: 'core', labelKey: 'timeline.scanner' },
  browser: { tier: 'core', labelKey: 'timeline.browser' },
  marker: { tier: 'core', labelKey: 'timeline.markers' },
  scope: { tier: 'core', labelKey: 'timeline.scope' },
  system: { tier: 'core', labelKey: 'timeline.system' },
  screenshot: { tier: 'situational', labelKey: 'timeline.screenshot' },
  file_transfer: { tier: 'situational', labelKey: 'timeline.files' },
  loot: { tier: 'situational', labelKey: 'timeline.loot' },
  credential_use: { tier: 'situational', labelKey: 'timeline.credentialUse' },
  cleanup: { tier: 'situational', labelKey: 'timeline.cleanup' },
  c2_checkin: { tier: 'situational', labelKey: 'timeline.c2Checkin' },
  pivot: { tier: 'situational', labelKey: 'timeline.pivot' },
  process: { tier: 'advanced', labelKey: 'timeline.process' },
  dns: { tier: 'advanced', labelKey: 'timeline.dns' }
}

/** The settings page a source's switch is on (Settings.tsx `SettingsPage`). */
export type CaptureSourcePage = 'hooks' | 'browser' | 'agents' | 'captureControl'

export interface CaptureTierSource {
  id: string
  tier: CaptureTier
  page: CaptureSourcePage
  /** i18n key of the name the source has where its switch is. */
  labelKey: string
  /** The row on the capture control page, when the source is on that page. */
  rowId?: string
}

/** The sources the operator turns on, by tier, in the order they are likely
 *  to be turned on. */
export const CAPTURE_TIER_SOURCES: readonly CaptureTierSource[] = [
  { id: 'commands', tier: 'core', page: 'hooks', labelKey: 'settings.pageHooks' },
  { id: 'http', tier: 'core', page: 'browser', labelKey: 'settings.httpCaptureGroup' },
  { id: 'agents', tier: 'core', page: 'agents', labelKey: 'settings.pageAgents' },
  { id: 'screenshot', tier: 'situational', page: 'captureControl', labelKey: 'settings.screenshotGroup', rowId: 'screenshot' },
  { id: 'file-watcher', tier: 'situational', page: 'captureControl', labelKey: 'settings.fileWatcherGroup', rowId: 'file-watcher' },
  { id: 'capture-browser', tier: 'situational', page: 'browser', labelKey: 'settings.browser' },
  { id: 'external', tier: 'situational', page: 'captureControl', labelKey: 'settings.externalCapture', rowId: 'external' },
  { id: 'process-monitor', tier: 'advanced', page: 'captureControl', labelKey: 'settings.processMonitorGroup', rowId: 'process-monitor' },
  { id: 'connection-monitor', tier: 'advanced', page: 'captureControl', labelKey: 'settings.connectionMonitorGroup', rowId: 'connection-monitor' },
  { id: 'dns', tier: 'advanced', page: 'browser', labelKey: 'captureTiers.source.dns' }
]

export function lanesOfTier(tier: CaptureTier): LaneId[] {
  return (Object.keys(LANE_TIER) as LaneId[]).filter((lane) => LANE_TIER[lane].tier === tier)
}

export function sourcesOfTier(tier: CaptureTier): CaptureTierSource[] {
  return CAPTURE_TIER_SOURCES.filter((source) => source.tier === tier)
}
