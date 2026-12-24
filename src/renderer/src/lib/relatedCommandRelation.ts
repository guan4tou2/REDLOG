// When a file was written, relative to a command listed under "Possible
// related commands" on that file's row. Two producers write the list, and only
// one of them records a relation:
//
// - a file-watcher row (core/causes-resolver.ts) stores `state`: `active`
//   when the command was still running as the write was seen, `recent` when
//   it had ended within the grace period before it;
// - an attached file's row (core/artifacts.ts, `artifact_added`) stores only
//   `event_id` and `method`. Its relation is read from the timestamps: the
//   file's `mtime` against the listed `command_end` row's end time and
//   `duration_sec`.
//
// When neither says, the answer is null and the chip names the command only.

import type { RedLogEvent } from '../../../core/db/event-types'
import { kindTagOf } from '../../../core/kinds/tag'

export type RelatedCommandRelation = 'during' | 'before-start' | 'after-end'

export function relatedCommandRelation(
  candidate: { state?: unknown },
  file: RedLogEvent,
  command: RedLogEvent | undefined
): RelatedCommandRelation | null {
  if (candidate.state === 'active') return 'during'
  if (candidate.state === 'recent') return 'after-end'
  const mtime = file.data?.mtime
  if (typeof mtime !== 'number' || !Number.isFinite(mtime)) return null
  if (!command || kindTagOf(command.agentType, command.data ?? {}) !== 'shell:command_end') return null
  const end = command.timestamp
  if (mtime > end) return 'after-end'
  const duration = command.data.duration_sec
  // Without a duration the start is unknown: only "after it ended" can be said.
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) return null
  return mtime < end - duration * 1000 ? 'before-start' : 'during'
}

export const RELATED_RELATION_KEY: Record<RelatedCommandRelation, string> = {
  during: 'timeline.detail.relatedDuring',
  'before-start': 'timeline.detail.relatedBeforeStart',
  'after-end': 'timeline.detail.relatedAfterEnd'
}
