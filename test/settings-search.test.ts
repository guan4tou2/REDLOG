import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { searchSettings } from '../src/renderer/src/lib/settingsSearch'
import { SETTINGS_SEARCH_KEYS } from '../src/renderer/src/lib/settingsSearchIndex'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'
// @ts-expect-error — plain ESM helper shared with the generator script
import { PAGE_SOURCES, pageKeys } from '../scripts/settings-search-sources.mjs'

// Settings search finds settings, not only page names (the box matched page
// labels alone, so a search for a field found nothing).
const tr = (dict: Record<string, string>) => (k: string): string => dict[k] ?? k
const read = (f: string): string =>
  fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components', f), 'utf8')

describe('settings search', () => {
  it.each([en, zh])('finds local preferences by synonym, full-width text or a single typo', dict => {
    for (const q of ['字級', '文字大小', 'ｚｏｏｍ', 'font   size', 'scle', 'densiyt']) {
      expect(searchSettings(q, tr(dict)).some(hit => hit.key === 'settings.uiScale')).toBe(true)
    }
    for (const q of ['updaets', 'updat', 'versoin', '升級']) {
      expect(searchSettings(q, tr(dict)).some(hit => hit.key === 'settings.aboutVersion')).toBe(true)
    }
    expect(searchSettings('UTC', tr(dict)).some(hit => hit.key === 'settings.displayZone')).toBe(true)
    expect(searchSettings('utx', tr(dict)).some(hit => hit.key === 'settings.displayZone')).toBe(false)
    expect(searchSettings('zoom', tr(dict), 0)).toEqual([])
  })

  it.each([[en, 'updates'], [zh, '更新']] as const)('points to the stable update group instead of transient status and action labels', (dict, query) => {
    expect(searchSettings(query, tr(dict)).filter(hit => hit.page === 'about'))
      .toEqual([{ page: 'about', key: 'settings.aboutVersion', text: dict['settings.aboutVersion'] }])
  })

  it('finds project identity and handoff on the project/scope page, away from display preferences', () => {
    for (const key of ['settings.engagement', 'settings.operatorGroup', 'settings.handoffProfile']) {
      expect(SETTINGS_SEARCH_KEYS.scope).toContain(key)
      expect(SETTINGS_SEARCH_KEYS.general).not.toContain(key)
    }
  })
  it('finds the periodic screenshot settings on the capture page, from their own group file (C3.4)', () => {
    for (const key of ['settings.screenshot.periodic.enable', 'settings.screenshot.periodic.intervalLabel', 'settings.screenshot.periodic.diffLabel']) {
      expect(SETTINGS_SEARCH_KEYS.captureControl).toContain(key)
    }
  })
  it('finds the CA setting without interpolation templates or foreign WSL states', () => {
    const hits = searchSettings('CA', tr(zh), 30, 'darwin')
    expect(hits.some(h => h.key === 'httpCapture.caReady' && h.text.includes('CA'))).toBe(true)
    expect(hits.some(h => h.text.includes('{{') || /WSL|cargo|calendar|localhost/.test(h.text))).toBe(false)
  })
  it('offers each platform only the HUD settings and wording it renders', () => {
    // Found in Windows acceptance: a search for HUD offered the Dock icon and
    // ⌘⇧P, neither of which exists there.
    const win = searchSettings('HUD', tr(zh), 30, 'win32')
    expect(win.some(h => /Dock|⌘|選單列|macOS/.test(h.text))).toBe(false)
    expect(win.some(h => h.text.includes('Ctrl+Shift+P'))).toBe(true)
    expect(searchSettings('Dock', tr(en), 30, 'linux')).toEqual([])
    expect(searchSettings('SSID', tr(en), 30, 'win32')).toEqual([])
    const mac = searchSettings('HUD', tr(zh), 30, 'darwin')
    expect(mac.some(h => h.text.includes('⌘⇧P'))).toBe(true)
    expect(mac.some(h => /系統匣|Ctrl\+Shift\+P/.test(h.text))).toBe(false)
    expect(searchSettings('Dock', tr(en), 30, 'darwin').length).toBeGreaterThan(0)
  })
  it('has an index entry for every key each page renders — regenerate with npm run gen:settings-search', () => {
    for (const page of Object.keys(PAGE_SOURCES)) {
      expect({ page, keys: SETTINGS_SEARCH_KEYS[page as keyof typeof SETTINGS_SEARCH_KEYS] })
        .toEqual({ page, keys: pageKeys(page, read, Object.keys(en)) })
    }
  })

  it('finds a field by words in its label, on the page that holds it', () => {
    const hits = searchSettings('loot', tr(en))
    // Spec 049: loot detection classifies what was already recorded, so it is
    // not a block on the capture page. #138 S2: it sits with the other data
    // rules, on the retention page.
    expect(hits.some((h) => h.page === 'retention' && h.key === 'settings.lootGroup')).toBe(true)
  })

  it('searches the displayed language', () => {
    const hits = searchSettings('戰利品', tr(zh))
    expect(hits.some((h) => h.page === 'retention' && h.text.includes('戰利品'))).toBe(true)
    expect(searchSettings('保存', tr(zh)).some((h) => h.page === 'retention')).toBe(true)
  })

  it.each([en, zh])('finds each retention budget and the delivery rules heading in the current language', (dict) => {
    for (const key of ['settings.rotationHttpBodies', 'settings.rotationCastStore', 'settings.rotationScreenshots', 'settings.retentionLoggedTier', 'settings.deliveryRules']) {
      const label = tr(dict)(key)
      const hits = searchSettings(label, tr(dict)).filter(hit => hit.page === 'retention')
      expect(hits).toEqual([{ page: 'retention', key, text: label }])
    }
  })

  it('returns nothing for an empty query, and nothing for a key with no translation', () => {
    expect(searchSettings('  ', tr(en))).toEqual([])
    expect(searchSettings('settings.', (k) => k)).toEqual([])
  })
})
