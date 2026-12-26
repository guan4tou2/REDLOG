import { useCallback, useMemo, type MutableRefObject } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import { eventTitle } from '../lib/eventTitle'
import { AMENDMENT_READ_FIELDS, isMarkerAmendment, isMarkerOriginal, markerHeadline } from '../lib/markerFold'
import { useCleanupTodoIds } from './useCleanupTodoIds'
import {
  badgeIndex, effectsIndex, foldIndex, observationStanding as observationStandingOf
} from '../lib/timelineIncremental'
import { useTimelineDerived } from './useTimelineDerived'

type T = (key: string, vars?: Record<string, string | number>) => string

/** #179: what each mark on the Timeline says, as indexes built once per flush:
 *  the reverse-effects index, the marker folds (a corrected finding shows its
 *  corrected words), the one title every consumer uses, and the badges. */
export function useMarkerWords({ events, rawEvents, standard, eventsMapRef, unfinishedIds, brokenAtId, t }: {
  /** The drawn rows. */
  events: RedLogEvent[]
  /** Every loaded row; the standard ruler badges command intervals from these. */
  rawEvents: RedLogEvent[]
  standard: boolean
  eventsMapRef: MutableRefObject<Map<string, RedLogEvent>>
  unfinishedIds: ReadonlySet<string>
  /** The row the last full verify found the chain broken at. */
  brokenAtId: string | null
  t: T
}) {
  // v0.6.89.5: reverse-effects index (feature 1) — `effectsById[causeId] =
  // [effectEventId, ...]`. Built once per events change; O(N × avg-causes).
  // Also the badges index (feature 3) so every dot render is O(1). The
  // broken-at id from the last full verify (feature 5) participates in the
  // badge set so the `⛓️‍💥` badge lights up on the offending row. Dismissing
  // the banner hides the banner only: the break stays marked until a verify
  // says otherwise.
  const effectsById = useTimelineDerived(effectsIndex, events)
  // ── What each marker says now (design turn 8b) ─────────────────────────
  //
  // TDZ contract, and it is not theoretical — the e2e has caught this exact
  // mistake twice in this file (see the `collapsedBands` note above). A hook's
  // dependency array evaluates during render, so nothing ABOVE this point may
  // name `foldById` or `titleOf`; every consumer is below.
  //
  // One walk of `events`, whose body is a type test — the marker lane is a
  // rounding error next to a scan's traffic, and this memo runs on every flush.
  const foldById = useTimelineDerived(foldIndex, events).folds
  // UI v2 §13.7: the main process says which markers are cleanup to-dos.
  const markerIds = useMemo(() => events.filter(isMarkerOriginal).map((e) => e.id), [events])
  const cleanupIds = useCleanupTodoIds(events[0]?.engagementId, markerIds)

  // The one place a marker's displayed text is decided. Every consumer calls
  // this rather than `eventTitle` so a corrected finding never shows the words
  // the operator retracted — and so the amendment row itself reads as the
  // correction it is rather than as a second finding.
  const titleOf = useCallback((e: RedLogEvent): string => {
    if (isMarkerAmendment(e)) {
      const d = e.data as Record<string, unknown>
      const original = eventsMapRef.current.get(String(d.markerId))
      const fields = AMENDMENT_READ_FIELDS.filter((f) => d[f] !== undefined)
        .map((f) => t(`marker.field.${f}`)).join('、')
      const of = original ? eventTitle(original, t) : String(d.markerId ?? '')
      return t('marker.amendmentRow', { title: of, fields })
    }
    const fold = foldById.get(e.id)
    if (!fold) {
      const title = unfinishedIds.has(e.id) ? `${eventTitle(e, t)} · ${t('timeline.command.unfinished')}` : eventTitle(e, t)
      return cleanupIds.has(e.id) ? t('marker.cleanupTitle', { title }) : title
    }
    const headline = markerHeadline(fold.effective.severity, fold.effective.title)
    return cleanupIds.has(e.id) ? t('marker.cleanupTitle', { title: headline }) : headline
  }, [foldById, t, unfinishedIds, cleanupIds])

  // The hover suffix that says a finding has been corrected. Empty for
  // everything else, so it composes into an existing title without a branch.
  const amendSuffix = useCallback((e: RedLogEvent): string => {
    const fold = foldById.get(e.id)
    return fold ? ` · ${t('marker.amendedTimes', { count: fold.amendCount })}` : ''
  }, [foldById, t])
  const amendCountOf = useCallback((id: string) => foldById.get(id)?.amendCount, [foldById])

  // Which violations no longer stand. Both are read from the rows themselves —
  // a `scope_cleared` naming one, or a newer violation covering the same source
  // event — so a withdrawn violation looks withdrawn on the track without the
  // original row being touched. Same slot and same TDZ contract as the fold
  // memos above: nothing higher may name these.
  const observationStanding = useTimelineDerived(observationStandingOf, events)

  const badgesById = useTimelineDerived(badgeIndex, standard ? rawEvents : events, brokenAtId, observationStanding.cleared, observationStanding.superseded)

  return { effectsById, foldById, titleOf, amendSuffix, amendCountOf, badgesById }
}
