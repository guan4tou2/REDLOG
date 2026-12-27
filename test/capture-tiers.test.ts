// C2.2: the three capture tiers cover every lane once, use the timeline's own
// labels, and point at switches that exist.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CAPTURE_TIERS, CAPTURE_TIER_SOURCES, LANE_TIER, lanesOfTier, sourcesOfTier } from '../src/core/capture-tiers'
import { LANE_DEFS } from '../src/core/kinds/registry'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'

describe('capture tiers', () => {
  it('puts each of the 17 lanes in exactly one tier', () => {
    expect(Object.keys(LANE_TIER).sort()).toEqual(Object.keys(LANE_DEFS).sort())
    expect(Object.keys(LANE_DEFS)).toHaveLength(17)
    const all = CAPTURE_TIERS.flatMap((tier) => lanesOfTier(tier))
    expect(all.sort()).toEqual(Object.keys(LANE_DEFS).sort())
  })

  it('names a lane the way the timeline does', () => {
    for (const [lane, def] of Object.entries(LANE_DEFS)) expect(LANE_TIER[lane as keyof typeof LANE_TIER].labelKey, lane).toBe(def.labelKey)
  })

  it('gives every tier at least one source and one lane', () => {
    for (const tier of CAPTURE_TIERS) {
      expect(sourcesOfTier(tier).length, tier).toBeGreaterThan(0)
      expect(lanesOfTier(tier).length, tier).toBeGreaterThan(0)
    }
  })

  it('has every label in both locales', () => {
    const keys = [...CAPTURE_TIER_SOURCES.map((s) => s.labelKey), ...Object.values(LANE_TIER).map((l) => l.labelKey)]
    for (const key of keys) {
      expect((en as Record<string, string>)[key], key).toBeTruthy()
      expect((zh as Record<string, string>)[key], key).toBeTruthy()
    }
  })

  it('lands only on rows the capture control page draws', () => {
    const page = fs.readFileSync(path.join(__dirname, '../src/renderer/src/components/settings/CaptureControlPage.tsx'), 'utf8')
    const ids = new Set([...page.matchAll(/data-source-id="([^"]+)"/g)].map((m) => m[1]))
    for (const v of page.matchAll(/(fileWatcher|processMonitor|connectionMonitor): '([^']+)'/g)) ids.add(v[2])
    for (const source of CAPTURE_TIER_SOURCES.filter((s) => s.rowId)) {
      expect(source.page, source.id).toBe('captureControl')
      expect(ids, source.id).toContain(source.rowId)
    }
  })
})
