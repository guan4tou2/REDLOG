import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// v0.11.7 (AUDIT W19 + V11). Both are properties of Timeline.tsx that regress
// silently: the panel keeps working, it just burns every frame recomputing, or
// stacks labels no one can read. Neither is visible to a rendering test at the
// scale where it matters.

const SRC = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'renderer', 'src', 'components', 'Timeline.tsx'), 'utf-8'
)
const SESSION_BANDS_SRC = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'renderer', 'src', 'lib', 'timelineSessionBands.ts'), 'utf-8'
)
const FILTERS_SRC = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'renderer', 'src', 'lib', 'timelineFilters.ts'), 'utf-8'
)

// Capture through the closing dependency array, not just up to it — a
// non-greedy match that stops at `}, [` cuts the deps off, which is half of
// what these tests are about.
const memoBody = (name: string): string => {
  const m = new RegExp(`const ${name} = useMemo[\\s\\S]*?\\n  \\}, \\[[^\\]]*\\]\\)`).exec(SRC)
  if (!m) throw new Error(`${name} memo not found`)
  return m[0]
}

describe('per-batch work (W19)', () => {
  it('the filter box asks nothing while it is empty', () => {
    // Spec 038 replaced the in-renderer search index, whose build was the most
    // expensive thing on the panel at 131,833 events, with an id check in the
    // persistence layer. The property that index guarded still holds: with
    // no query there is no work, not a round trip per flush. The rule lives in
    // lib/timelineQueryMatchStore.ts (#179), tested by behaviour in
    // test/timeline-query-match-store.test.ts; the Timeline only feeds it.
    expect(SRC).toContain('matchStore.sync(queryKey, parsedQuery, rawEvents)')
    expect(SRC).toContain('ids, parsed, filter: eventFilterRef.current, excludeHousekeeping: true')
  })

  it('the match check follows the query and the rows, once per row', () => {
    // Checked ids are cached per query and filter, so a flush asks only about
    // rows it has not asked about; a new query or filter starts the cache over.
    // test/timeline-query-match-store.test.ts checks both on the store.
    expect(SRC).toContain('}, [queryKey, rawEvents])')
  })

  it('delegates live batching to the controller covered by timeline-live behavior tests', () => {
    // #179: the Timeline's rows (pages and live) are wired in useTimelineRows.
    const ROWS = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'renderer', 'src', 'hooks', 'useTimelineRows.ts'), 'utf-8'
    )
    expect(SRC).toContain('useTimelineRows(active, filterKey')
    expect(ROWS).toContain('useTimelineLive(eventFilterRef, generationRef, rowBuffer.byId, rowBuffer.sorted')
  })
})

describe('session band labels (V11)', () => {
  it('assigns overlapping bands to different rows', () => {
    // Two terminals open at once is the normal case for an operator with a
    // shell and a listener; both labels drew at their own top-left and neither
    // was readable.
    // The logic was extracted to timelineSessionBands.ts — verify delegation
    // and that the extracted module has the actual algorithm.
    expect(SRC, 'Timeline delegates to buildSessionBands')
      .toMatch(/buildSessionBands\(/)
    expect(SESSION_BANDS_SRC, 'greedy interval colouring over x0-sorted bands')
      .toMatch(/rowEnds\.findIndex\(\(end\) => end <= b\.x0\)/)
    expect(SESSION_BANDS_SRC, 'clearance must account for the label, not just the band')
      .toMatch(/labelClearancePx/)
  })

  it('offsets the label by its row and hides it on a band too narrow to hold it', () => {
    // The bands are drawn by TimelineTrackBackdrop (#179).
    const BACKDROP = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'renderer', 'src', 'components', 'timeline', 'TimelineTrackBackdrop.tsx'), 'utf-8'
    )
    expect(BACKDROP).toMatch(/top: b\.row \* 12/)
    expect(BACKDROP, 'a 60px label bleeding out of a 4px band is worse than none')
      .toMatch(/\{w >= 34 && \(/)
  })
})
