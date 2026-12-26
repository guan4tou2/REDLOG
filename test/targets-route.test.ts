// UI v2 spec PR 3a: every view id the old Targets pages had still opens a
// place in the one Targets view, and that place exists: a deep link never
// lands on a tab its row does not have.

import { describe, expect, it } from 'vitest'
import { TARGETS_VIEW_IDS, isTargetsView, tabsFor, targetsPlaceFor } from '../src/renderer/src/lib/targetsRoute'
import { DEFAULT_ORDER, SECONDARY_VIEWS, shellViewFor } from '../src/renderer/src/lib/sidebarOrder'

describe('the old Targets view ids', () => {
  it('maps each one to its row, tab and section', () => {
    expect(Object.fromEntries(TARGETS_VIEW_IDS.map((id) => [id, targetsPlaceFor(id)]))).toEqual({
      targets: { row: 'all', tab: 'http' },
      scope: { row: 'observations' },
      http_history: { row: 'all', tab: 'http' },
      evidence: { row: 'all', tab: 'facts', section: 'files' },
      screenshots: { row: 'all', tab: 'facts', section: 'screenshots' },
      loot: { row: 'all', tab: 'facts', section: 'loot' }
    })
  })

  it('lands every one on a tab its row has, and a section only under Facts & Loot', () => {
    for (const id of TARGETS_VIEW_IDS) {
      const place = targetsPlaceFor(id)!
      const tabs = tabsFor(place.row)
      if (place.tab) expect(tabs, id).toContain(place.tab)
      else expect(tabs, id).toEqual([])
      if (place.section) expect(place.tab, id).toBe('facts')
    }
  })

  it('covers every view the shell puts under Targets, and nothing else', () => {
    const known = [...DEFAULT_ORDER, ...SECONDARY_VIEWS, 'settings']
    const underTargets = known.filter((v) => shellViewFor(v) === 'targets')
    expect([...underTargets].sort()).toEqual([...TARGETS_VIEW_IDS].sort())
    for (const v of known.filter((v) => !underTargets.includes(v))) {
      expect(isTargetsView(v), v).toBe(false)
      expect(targetsPlaceFor(v), v).toBeNull()
    }
  })
})
