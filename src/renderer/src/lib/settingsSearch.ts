import type { SettingsPage } from '../components/Settings'
import { SETTINGS_SEARCH_KEYS } from './settingsSearchIndex'

export interface SettingsHit {
  key: string
  page: SettingsPage
  /** The rendered text that matched — a group title, a field label or a hint. */
  text: string
}

// Rendered only on macOS (`isMacOS` in the pages), or only elsewhere. The index
// is generated from page sources and so holds both sides of each branch; a hit
// for the other platform's wording leads to a field that page never shows.
const MAC_ONLY = new Set([
  'settings.showWifiNameHint',
  'settings.overlayShowInDock',
  'settings.overlayShowInDockHint',
  'settings.overlayAutoShowHint',
  'settings.overlayPassThroughHint'
])
const NOT_MAC = new Set(['settings.overlayAutoShowHintTray', 'settings.overlayPassThroughHintTray'])

// Only stable, visible headings are destinations for alternative spellings.
// Use the current locale's heading as the result, never the search synonym.
const ALIASES: Record<string, string[]> = {
  'settings.uiScale': ['縮放', '字級', '字體大小', '文字大小', '放大', '密度', '版面', 'zoom', 'font size', 'text size', 'scale', 'density', 'layout'],
  'settings.language': ['語言', '繁中', '英文', 'language', 'locale', 'english', 'chinese'],
  'settings.displayZone': ['時區', '世界時間', 'time zone', 'timezone', 'utc'],
  'settings.aboutVersion': ['版本', '更新', '升級', 'version', 'update', 'updates', 'upgrade', 'build'],
  'settings.debugLog': ['除錯日誌', '偵錯', '日誌位置', 'debug log', 'debugging', 'log location']
}

/** One omitted, extra, substituted or transposed letter. Avoid fuzzy matches
 *  on short abbreviations and arbitrary long queries. */
function nearWord(a: string, b: string): boolean {
  if (!/^[a-z]{4,24}$/.test(a) || !/^[a-z]{4,24}$/.test(b) || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length !== b.length) return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(a.length < b.length))
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
}

/** Every setting whose rendered text contains `query`, page by page. The box
 *  used to match page names only, so "proxy" or "保留" found nothing unless it
 *  happened to be a page name. */
export function searchSettings(
  query: string,
  t: (key: string) => string,
  limit = Infinity,
  platform?: string
): SettingsHit[] {
  const q = query.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!q || limit <= 0) return []
  const hits: SettingsHit[] = []
  const related: SettingsHit[] = []
  const approximate: SettingsHit[] = []
  const seen = new Set<string>()
  for (const [page, keys] of Object.entries(SETTINGS_SEARCH_KEYS) as Array<[SettingsPage, readonly string[]]>) {
    for (const key of keys) {
      // The version heading is always present, while update states and
      // actions disappear as the check progresses.
      if (page === 'about' && (key.startsWith('update.') || key === 'settings.checkUpdate' || key === 'settings.debugLogReveal')) continue
      if (key.startsWith('settings.home.badge.')) continue
      if (platform !== 'win32' && key.startsWith('settings.wsl.')) continue
      if ((platform === 'darwin' ? NOT_MAC : MAC_ONLY).has(key)) continue
      // A template is a runtime state, not a field label. CA has a stable
      // target even before its path is generated; no literal {{path}} leaks.
      if (key === 'httpCapture.caMissing') continue
      const text = key === 'httpCapture.caReady' ? `${t('firstRun.http.caLink')} (CA)` : t(key)
      if (text.includes('{{')) continue
      if (!text || text === key) continue
      const label = text.normalize('NFKC').toLowerCase()
      const exact = /^[a-z]{1,3}$/.test(q) ? label.split(/[^a-z]+/).includes(q) : label.includes(q)
      const aliases = ALIASES[key]
      const destination = exact ? hits : aliases?.includes(q) ? related
        : aliases?.some(word => nearWord(q, word)) ? approximate : null
      if (!destination) continue
      const id = `${page}\0${text}`
      if (seen.has(id)) continue
      seen.add(id)
      destination.push({ key, page, text })
      if (hits.length >= limit) return hits
    }
  }
  return (hits.length || related.length ? hits.concat(related) : approximate).slice(0, limit)
}
