// One place that decides what a timestamp looks like (docs/UIUX-STANDARD.md §9).
//
// Three rules, and each existed because the app was breaking it:
//
//   24-hour, always. Bare `toLocaleTimeString()` renders "3:04:05 PM" for
//   anyone whose locale says so, and a red-team log that mixes 3:04 PM with
//   15:04 is a log an auditor has to reason about instead of read.
//
//   Relative time is for freshness only — "last checked 3s ago", where the
//   age *is* the information. An event, an axis tick, a transcript line and
//   anything exported carries an absolute time, because "2 hours ago" stops
//   being true the moment it is written down, and these are records.
//
//   Exports are ISO 8601. Whatever reads them next is not a person.
//
// The display zone lives here too (spec 038). The Timeline kept its own
// Local / UTC / Project picker and its own formatter, so one event could read
// 15:04 on the Timeline and 07:04Z nowhere else, and this module did not know
// timestamps could have a zone at all. Now one zone, chosen in Settings ▸
// General, is read by the only event-time printers, the three below. A UTC
// time carries `Z`, because a UTC time that does not say so is a time you
// have to ask someone about; a local time is unmarked.

import { useSyncExternalStore } from 'react'

const pad = (n: number): string => String(n).padStart(2, '0')

// ── Display zone ─────────────────────────────────────────────────────────────
//
// A per-machine viewing preference, not project evidence: exports stay ISO
// 8601 whatever it is. Held in memory after the first read, because every row
// of every list prints through here.

export type DisplayZone = 'local' | 'utc'

const ZONE_KEY = 'redlog-display-zone'
/** The Timeline's own picker, before the zone was app-wide. */
const TIMELINE_TZ_KEY = 'redlog-timeline-tz'

let zone: DisplayZone | null = null
const listeners = new Set<() => void>()

function readZone(): DisplayZone {
  try {
    const stored = localStorage.getItem(ZONE_KEY)
    if (stored === 'local' || stored === 'utc') return stored
    // First read: the Timeline's choice carries over. Its "project" zone
    // could never be set, so it always printed Local.
    const legacy = localStorage.getItem(TIMELINE_TZ_KEY)
    if (legacy !== null) {
      const carried: DisplayZone = legacy === 'utc' ? 'utc' : 'local'
      localStorage.setItem(ZONE_KEY, carried)
      return carried
    }
  } catch { /* storage unavailable: Local */ }
  return 'local'
}

function changeZone(next: DisplayZone): void {
  if (zone === next) return
  zone = next
  for (const listener of listeners) listener()
}

export function getDisplayZone(): DisplayZone {
  if (zone === null) zone = readZone()
  return zone
}

export function setDisplayZone(next: DisplayZone): void {
  try { localStorage.setItem(ZONE_KEY, next) } catch { /* this window still follows it */ }
  changeZone(next)
}

// The HUD is another window. `storage` fires there, never in the window that
// wrote, so the one that changed it has already heard through setDisplayZone.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === null || e.key === ZONE_KEY) changeZone(readZone())
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The zone, for a surface that stays mounted while it changes: the caller
 *  re-renders, and so reprints, when it does. */
export function useDisplayZone(): DisplayZone {
  return useSyncExternalStore(subscribe, getDisplayZone, getDisplayZone)
}

interface Clock { utc: boolean; y: number; mo: number; d: number; h: number; mi: number; s: number }

/** The wall-clock fields of `ms` in the display zone. */
function clock(ms: number): Clock {
  const t = new Date(ms)
  return getDisplayZone() === 'utc'
    ? { utc: true, y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() }
    : { utc: false, y: t.getFullYear(), mo: t.getMonth() + 1, d: t.getDate(), h: t.getHours(), mi: t.getMinutes(), s: t.getSeconds() }
}

const hm = (c: Clock, seconds?: boolean): string => `${pad(c.h)}:${pad(c.mi)}${seconds ? `:${pad(c.s)}` : ''}`
const ymd = (c: Clock, year = true): string => `${year ? `${c.y}-` : ''}${pad(c.mo)}-${pad(c.d)}`
const mark = (c: Clock): string => (c.utc ? 'Z' : '')

/** `15:04`, or `15:04:05` with seconds. `07:04Z` in UTC. */
export function formatTime(ms: number, opts: { seconds?: boolean } = {}): string {
  if (!Number.isFinite(ms)) return ''
  const c = clock(ms)
  return `${hm(c, opts.seconds)}${mark(c)}`
}

/** `2026-08-20` — date only, for compact display. `2026-08-20Z` in UTC: the
 *  day is UTC's, which is not the local one near midnight. */
export function formatDate(ms: number): string {
  if (!Number.isFinite(ms)) return ''
  const c = clock(ms)
  return `${ymd(c)}${mark(c)}`
}

/** `2026-08-20 15:04`, or with seconds. `2026-08-20 07:04Z` in UTC. Sortable
 *  as text, which the locale-ordered forms are not. `year: false` is for an
 *  axis tick, `08-20 15:04`. */
export function formatDateTime(ms: number, opts: { seconds?: boolean; year?: boolean } = {}): string {
  if (!Number.isFinite(ms)) return ''
  const c = clock(ms)
  return `${ymd(c, opts.year !== false)} ${hm(c, opts.seconds)}${mark(c)}`
}

/** The time alone for today, the date as well for any other day (both in the
 *  display zone). A bare `14:12` on a row from last week reads as today. */
export function formatWhen(ms: number, opts: { seconds?: boolean; year?: boolean; now?: number } = {}): string {
  if (!Number.isFinite(ms)) return ''
  return formatDate(ms) === formatDate(opts.now ?? Date.now())
    ? formatTime(ms, opts)
    : formatDateTime(ms, opts)
}

/**
 * Age, for freshness fields only. Everything else takes an absolute time.
 * `t` is passed in rather than imported, so the strings stay translatable
 * without this module reaching into the i18n context.
 */
export function formatFreshness(
  ms: number,
  t: (key: string, vars?: Record<string, string | number>) => string,
  now: number = Date.now()
): string {
  if (!Number.isFinite(ms)) return ''
  const secs = Math.max(0, Math.floor((now - ms) / 1000))
  if (secs < 5) return t('time.justNow')
  if (secs < 60) return t('time.sAgo', { s: secs })
  const mins = Math.floor(secs / 60)
  if (mins < 60) return t('time.mAgo', { m: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t('time.hAgo', { h: hours })
  return t('time.dAgo', { d: Math.floor(hours / 24) })
}

/** How long something has lasted, in its largest whole unit: "12 分鐘",
 *  "2 小時". For a condition's age, where "since 12 minutes ago" reads as a
 *  time and "lasting 12 minutes" reads as the length it is. */
export function formatDuration(
  ms: number,
  t: (key: string, vars?: Record<string, string | number>) => string
): string {
  const secs = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000))
  if (secs < 60) return t('time.durS', { s: secs })
  const mins = Math.floor(secs / 60)
  if (mins < 60) return t('time.durM', { m: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t('time.durH', { h: hours })
  return t('time.durD', { d: Math.floor(hours / 24) })
}

/** Below this the two times are the same event as far as a reader is
 *  concerned; live capture lands well under it. */
const LAG_FLOOR_MS = 1000

/**
 * The gap between when something happened and when RedLog wrote it down, for
 * the badge that appears only when the two differ — a replayed transcript, a
 * spool that sat offline. Deliberately coarse: the badge exists to say "this
 * row was not captured live", and the exact millisecond belongs in the detail
 * panel rather than in a row the eye scans. Returns '' for a gap too small to
 * be worth a badge, which is the common case.
 */
export function formatLag(
  ms: number,
  t: (key: string, vars?: Record<string, string | number>) => string
): string {
  if (!Number.isFinite(ms) || ms < LAG_FLOOR_MS) return ''
  const secs = Math.round(ms / 1000)
  if (secs < 60) return t('time.lagS', { s: secs })
  const mins = Math.floor(secs / 60)
  if (mins < 60) return t('time.lagM', { m: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t('time.lagH', { h: hours })
  return t('time.lagD', { d: Math.floor(hours / 24) })
}

/**
 * A measured elapsed time short enough for a narrow column, never more than
 * seven characters below 100 hours: `999 ms`, `59.9s`, `2m 3s`, `1h 0m`. The
 * units are the symbols the Timeline and command rows already print. Rounding
 * goes up a unit rather than printing `60.0s` or `60s`. The exact value belongs
 * in the cell's `title`.
 */
export function formatElapsedMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`
  const tenths = Math.round(ms / 100)
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`
  const secs = Math.round(ms / 1000)
  if (secs < 3600) return `${Math.floor(secs / 60)}m ${secs % 60}s`
  const mins = Math.round(ms / 60_000)
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}

/** Human-readable byte size: `1.2 MB`, `340 KB`, etc. */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/** `UTC` or `UTC+8` / `UTC+5:30`: the display zone as its offset alone, for
 *  where the full label does not fit. */
export function zoneOffset(zone: 'local' | 'utc'): string {
  if (zone === 'utc') return 'UTC'
  const off = -new Date().getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  const abs = Math.abs(off)
  const hm = `${Math.trunc(abs / 60)}${abs % 60 ? `:${String(abs % 60).padStart(2, '0')}` : ''}`
  return `UTC${sign}${hm}`
}

/** `UTC` or `Local (UTC+8)`: the zone every time on this page is drawn in. */
export function zoneLabel(zone: 'local' | 'utc', t: (k: string) => string): string {
  return zone === 'utc' ? 'UTC' : `${t('filter.localTime')} (${zoneOffset(zone)})`
}
