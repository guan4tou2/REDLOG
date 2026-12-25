import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { KINDS, kindOf, LANE_DEFS, TIER_CHANGES, KIND_REGISTRY_VERSION } from '../../src/core/kinds/registry'
import { INTERVALS, STATES } from '../../src/core/kinds/intervals'
import { scanInventory, kindIds } from './inventory'
import tiers from './golden/01-LOGGED-TIER.json'
import lanes from './golden/12-LANES-BANDS-toLane.json'
import actions from './golden/10-activityClassification.json'
import pauseExempt from './golden/02-PAUSE-EXEMPT-AGENT-TYPES.json'
import work from './golden/19-EVIDENCE-SQL-isEvidence.json'

const ROOT = path.join(__dirname, '../..')
const activeWriters = kindIds(scanInventory(ROOT).hits).map(id => id.includes(':') ? id : id + ':')

describe('core kind registry (Spec 072 T011–T013)', () => {
  it('registers every writer once and identifies the retired kinds', () => {
    const entries = KINDS.map(row => row.id)
    expect(new Set(entries).size).toBe(entries.length)
    const exact = new Set<string>(entries.filter(id => !id.endsWith(':*')))
    for (const id of activeWriters) expect(exact.has(id), id).toBe(true)
    expect(KINDS.filter(row => row.familyReason).map(row => row.id).sort()).toEqual(['agent:*', 'external:*', 'terminal:*'])
    const legacy = KINDS.filter(row => row.status === 'legacy')
    expect(legacy.map(row => row.id).sort()).toEqual([
      'pivot:agent_connect', 'pivot:closed', 'pivot:interactive', 'pivot:port_forward', 'pivot:proxied', 'pivot:route_add',
      'pivot:socks_up', 'pivot:tunnel_start',
      'shell:command', 'system:api_started', 'system:bookmarks_pruned', 'system:producer_heartbeat', 'system:sanitized', 'terminal:session_start'
    ])
    // producer_heartbeat is still emitted by the old pcap plugin. FR-007
    // confines it to the legacy ingress while the producer migration waits.
    expect(legacy.filter(row => activeWriters.includes(row.id)).map(row => row.id)).toEqual(['system:producer_heartbeat'])
    for (const row of legacy) {
      expect(row.legacy?.reason, row.id).toBeTruthy()
      expect(row.writers, row.id).toEqual(['legacy'])
    }
    for (const row of KINDS.filter(row => row.status === 'active' && !row.familyReason)) {
      expect(activeWriters, row.id).toContain(row.id)
    }
  })

  it('preserves the frozen tier, lane, band and activity action on the default examples', () => {
    const tierAnswers: Record<string, string> = tiers.answers
    const laneAnswers: Record<string, { lane: string; band: string }> = lanes.answers
    const actionAnswers: Record<string, string> = actions.answers
    const exemptAnswers: Record<string, boolean> = pauseExempt.answers
    const workAnswers: Record<string, boolean> = work.answers
    expect(KIND_REGISTRY_VERSION).toBe(1)
    expect(TIER_CHANGES).toEqual([])
    for (const row of KINDS.filter(row => row.status === 'active' && !row.familyReason)) {
      const id = row.id.endsWith(':') ? row.id.slice(0, -1) : row.id
      expect(row.tier, id).toBe(tierAnswers[id])
      expect({ lane: row.lane, band: row.band }, id).toEqual(laneAnswers[id])
      expect(row.activity.action, id).toBe(actionAnswers[id])
      expect(row.pause === 'exempt', id).toBe(exemptAnswers[id])
      expect(row.counts.work, id).toBe(workAnswers[id])
      expect(LANE_DEFS[row.lane].band, id).toBe(row.band)
    }
  })

  it('connects interval edges, transitions and annotations to declarations', () => {
    const starts = new Set<string>(INTERVALS.flatMap(def => def.start))
    const ends = new Set<string>(INTERVALS.flatMap(def => [...def.end, ...def.supersededBy ?? [], ...def.groupSupersededBy ?? []]))
    const states = new Set<string>([...starts, ...ends, ...STATES.flatMap(def => def.transitions)])
    for (const row of KINDS) {
      if (row.shape === 'start') expect(starts.has(row.id), row.id).toBe(true)
      if (row.shape === 'end') expect(ends.has(row.id), row.id).toBe(true)
      if (row.role === 'state') expect(states.has(row.id) || row.shape === 'chunk', row.id).toBe(true)
      if (row.role === 'annotation') expect(row.annotation?.attachesTo, row.id).toBeTruthy()
    }
    expect(kindOf({ agentType: 'scanner', data: { subtype: 'c2_pivot', state: 'closed' } })?.shape).toBe('transition')
    expect(kindOf({ agentType: 'scanner', data: { subtype: 'capture_gap' } })?.shape).toBe('span-in-data')
  })
})
