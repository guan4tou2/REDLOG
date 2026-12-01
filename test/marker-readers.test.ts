// Old rows are never rewritten. A mark written before 2026-12-01 carries
// `severity` and `category`; one written after carries neither. Every reader of
// a mark's headline, dot or summary reads both shapes, and each pair below pins
// that: a row WITH the keys reads exactly as it always did, a row WITHOUT them
// reads as its title alone, and nothing prints `INFO:`, `undefined` or a dot
// the row never earned.
import { describe, it, expect } from 'vitest'
import { eventTitle } from '../src/renderer/src/lib/eventTitle'
import { dotShape, shapeTitle } from '../src/renderer/src/lib/timelineDomain'
import { foldMarker, markerHeadline } from '../src/renderer/src/lib/markerFold'
import { carriesState } from '../src/renderer/src/lib/timelineSelection'
import { neverFold } from '../src/renderer/src/lib/timelineFold'
import type { RedLogEvent } from '../src/core/db/events'

let seq = 0
const mark = (data: Record<string, unknown>): RedLogEvent => {
  seq += 1
  return {
    id: `m-${seq}`, timestamp: 1_700_000_000_000 + seq, engagementId: 'eng', sessionId: 's', operatorId: 'op',
    agentType: 'marker', hostname: 'h', sourceIP: null, targetId: null, data,
    createdAt: 1_700_000_000_000 + seq, monotonicNs: `${String(1_700_000_000_000).padStart(14, '0')}-${String(seq).padStart(20, '0')}`
  } as RedLogEvent
}
const old = (severity: string, extra: Record<string, unknown> = {}): RedLogEvent =>
  mark({ title: 'Found admin panel', notes: 'n', severity, category: 'custom', ...extra })
const fresh = (extra: Record<string, unknown> = {}): RedLogEvent => mark({ title: 'Found admin panel', notes: 'n', ...extra })

describe('lib/eventTitle: the headline of a mark', () => {
  it('keeps the severity prefix of a row that has one', () => {
    expect(eventTitle(old('info'))).toBe('INFO: Found admin panel')
    expect(eventTitle(old('important'))).toBe('IMPORTANT: Found admin panel')
    expect(eventTitle(old('critical'))).toBe('CRITICAL: Found admin panel')
  })
  it('reads a row with no severity as its title alone', () => {
    expect(eventTitle(fresh())).toBe('Found admin panel')
    expect(eventTitle(fresh({ category: 'custom' }))).toBe('Found admin panel')
  })
  it('still reads an amendment row as the fields it carries, severity included', () => {
    const amended = mark({ subtype: 'amended', markerId: 'x', _causes: ['x'], title: 'New', severity: 'critical' })
    expect(eventTitle(amended)).toBe('New · critical')
    expect(eventTitle(mark({ subtype: 'amended', markerId: 'x', _causes: ['x'], notes: 'n2' }))).toBe('n2')
  })
})

describe('lib/timelineDomain: the dot and its tooltip', () => {
  it('draws the shape of a severity the row has', () => {
    expect(dotShape(old('critical'))).toEqual({ shape: 'ring', scale: 1.5 })
    expect(dotShape(old('important'))).toEqual({ shape: 'circle', scale: 1.25 })
    expect(dotShape(old('info'))).toEqual({ shape: 'circle', scale: 1 })
    expect(shapeTitle(old('critical'), (k) => k)).toBe(' · marker.severity.critical')
  })
  it('draws the plain dot, with no tooltip suffix, for a row with none', () => {
    expect(dotShape(fresh())).toEqual({ shape: 'circle', scale: 1 })
    expect(shapeTitle(fresh(), (k) => k)).toBe('')
  })
  it('lets an old severity amendment decide the shape of either row', () => {
    expect(dotShape(old('info'), 'critical')).toEqual({ shape: 'ring', scale: 1.5 })
    expect(dotShape(fresh(), 'important')).toEqual({ shape: 'circle', scale: 1.25 })
  })
})

describe('lib/markerFold + Search: the summary of a folded mark', () => {
  // SearchPanel's `eventSummary` spreads the fold over the row's data.
  const summary = (e: RedLogEvent, amendments: RedLogEvent[]): string => {
    const fold = foldMarker(e, amendments)
    return eventTitle({ ...e, data: { ...e.data, ...fold.effective } })
  }
  it('a row with a severity keeps its prefix after a title amendment', () => {
    const m = old('important')
    const a = mark({ subtype: 'amended', markerId: m.id, _causes: [m.id], title: 'Corrected' })
    expect(summary(m, [a])).toBe('IMPORTANT: Corrected')
  })
  it('a row without one stays a title alone after a title amendment', () => {
    const m = fresh()
    const a = mark({ subtype: 'amended', markerId: m.id, _causes: [m.id], title: 'Corrected' })
    expect(summary(m, [a])).toBe('Corrected')
  })
  it('an old severity amendment of a row with none gives it the prefix it was amended to', () => {
    const m = fresh()
    const a = mark({ subtype: 'amended', markerId: m.id, _causes: [m.id], severity: 'critical' })
    expect(summary(m, [a])).toBe('CRITICAL: Found admin panel')
  })
})

describe('lib/markerFold markerHeadline: the one place Timeline and eventTitle both ask', () => {
  it('prefixes only a severity that is there', () => {
    expect(markerHeadline('critical', 'T')).toBe('CRITICAL: T')
    expect(markerHeadline(undefined, 'T')).toBe('T')
    expect(markerHeadline(7, 'T')).toBe('T')
  })
})

describe('what makes a mark stop the skip-ahead walk and refuse to fold', () => {
  it('is the agent type, so a mark with no severity still does', () => {
    for (const e of [old('info'), old('critical'), fresh()]) {
      expect(carriesState(e)).toBe(true)
      expect(neverFold(e)).toBe(true)
    }
  })
})
