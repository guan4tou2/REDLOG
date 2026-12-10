import { writeDeliveryMark } from '../../src/core/delivery/marks'
import { exclusionStatus } from '../../src/core/delivery/load'

// What the inspector's 「不匯出」 toggle does (the `delivery:setExcluded` handler,
// src/main/ipc/data-export.ts): one delivery mark on the row, `withhold` to
// leave it out, `clear` to take it back. Tests call this rather than the IPC
// handler, which needs a window's worth of context.

const WHO = { engagementId: 'eng', operatorId: 'op' }

export function excludeRow(
  eventId: string,
  decision: 'withhold' | 'clear' = 'withhold',
  who: { engagementId: string; operatorId: string } = WHO
): void {
  writeDeliveryMark({ decision, reason: 'operator-excluded', selector: { t: 'ids', ids: [eventId] } }, who)
}

/** The ids, of `candidates`, that the marks now leave out as the operator's exclusion. */
export function excludedAmong(candidates: string[]): string[] {
  return candidates.filter((id) => exclusionStatus(id).excluded).sort()
}
