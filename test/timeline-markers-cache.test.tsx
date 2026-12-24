// @vitest-environment jsdom
//
// #19: a cluster's type names and its dimming are kept per cluster object, so a
// scroll frame that re-renders the same clusters does not walk their events
// again. What a mark says and whether it is dimmed must still follow every
// input it reads: the lane labels, the plugin types, and the focus chain or the
// filter box's matches.

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { TimelineMarkers } from '../src/renderer/src/components/timeline/TimelineMarkers'
import { LANES, type LaneId } from '../src/renderer/src/lib/timelineDomain'
import type { TimelineCluster } from '../src/renderer/src/lib/timelineGeometry'
import type { RedLogEvent } from '../src/core/db/event-types'

afterEach(cleanup)

const ev = (id: string, agentType: string): RedLogEvent => ({
  id, agentType, timestamp: 1000, createdAt: 1000, engagementId: 'e', sessionId: 's', operatorId: 'o',
  hostname: 'h', sourceIP: null, targetId: null, data: {}, hash: 'h', prevHash: null
} as unknown as RedLogEvent)

const cluster = (key: string, events: RedLogEvent[]): TimelineCluster =>
  ({ key, lane: 'shell', li: 0, x: 10, y: 10, w: 24, dx: 0, hitW: 27, events })

const labels = (suffix: string): Record<LaneId, string> =>
  Object.fromEntries(LANES.map((l) => [l, `${l}${suffix}`])) as Record<LaneId, string>

const t = (key: string, vars?: Record<string, string | number>): string => (vars ? `${key}:${JSON.stringify(vars)}` : key)
const ref = <T,>(current: T) => ({ current })

function draw(clusters: TimelineCluster[], over: Partial<Parameters<typeof TimelineMarkers>[0]> = {}) {
  const props: Parameters<typeof TimelineMarkers>[0] = {
    clusters, selectedId: null, standard: true, tabStopKey: undefined, foldById: new Map(), badgesById: new Map(),
    focusChain: null, filterMatches: null, focusAnchor: null, pluginTypes: [], laneLabels: labels(''),
    excludedIds: new Set(), titleOf: (e) => e.id, amendSuffix: () => '', hoveredRef: ref(null), didPan: ref(false),
    onOpenCluster: () => {}, onPick: () => {}, onOpen: () => {}, t, ...over
  }
  return props
}

const names = (): string[] => [...document.querySelectorAll('[data-timeline-event]')].map((b) => b.getAttribute('aria-label') ?? '')
const dims = (): boolean[] => [...document.querySelectorAll('[data-timeline-event]')].map((b) => (b.getAttribute('aria-label') ?? '').includes('timeline.notMatching'))

describe('TimelineMarkers keeps per-cluster answers without going stale', () => {
  const a = cluster('a', [ev('a1', 'shell'), ev('a2', 'scanner'), ev('a3', 'shell')])
  const b = cluster('b', [ev('b1', 'dns'), ev('b2', 'dns')])

  it('names every type a cluster holds, and renames when the labels change', () => {
    const { rerender } = render(<TimelineMarkers {...draw([a, b])} />)
    expect(names()[0]).toContain('shell、scanner')
    expect(names()[1]).toContain('dns')
    // The same cluster objects, as on a scroll frame: the same words.
    rerender(<TimelineMarkers {...draw([a, b])} />)
    expect(names()[0]).toContain('shell、scanner')
    // New labels (a locale change): the cached words are not reused.
    rerender(<TimelineMarkers {...draw([a, b], { laneLabels: labels('!') })} />)
    expect(names()[0]).toContain('shell!、scanner!')
    expect(names()[1]).toContain('dns!')
  })

  it('dims by the set it is given, and follows a new set', () => {
    const { rerender } = render(<TimelineMarkers {...draw([a, b], { filterMatches: new Set(['a2']) })} />)
    expect(dims()).toEqual([false, true])
    rerender(<TimelineMarkers {...draw([a, b], { filterMatches: new Set(['b1']) })} />)
    expect(dims()).toEqual([true, false])
    rerender(<TimelineMarkers {...draw([a, b], { filterMatches: null })} />)
    expect(dims()).toEqual([false, false])
  })
})
