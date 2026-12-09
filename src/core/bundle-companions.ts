import Database from 'better-sqlite3'
import type { RedLogEvent } from './db/event-types'
import type { DeliveryItem } from './delivery/deliver'
import { compareEventOrder } from './event-order'
import { kindsJsonFor } from './kinds/export'
import { kindTagOf } from './kinds/tag'
import type { KindRow, KindTag, PluginKind } from './kinds/types'
import { intervalProjection, type IntervalSpan } from './projections/intervals'

type CompanionRow = Pick<RedLogEvent, 'id' | 'timestamp' | 'rowId' | 'tier' | 'engagementId' | 'sessionId' | 'agentType' | 'data'>

/** Build v5 companions from the same ordered delivery stream as the evidence
 * files. The caller provides rows in event order and writes the new seal
 * after this pass. Only kind identities are retained in JS across rows.
 */
export function rebuildBundleCompanions(
  items: Iterable<DeliveryItem<CompanionRow>>,
  writeInterval: (span: IntervalSpan) => void,
  plugins?: ReadonlyMap<KindTag, PluginKind>
): string {
  const projection = new Database(':memory:')
  const kinds = new Map<KindTag, KindRow>()
  function* completeRows(): Generator<CompanionRow> {
    let previous: CompanionRow | undefined
    for (const item of items) {
      if (item.kind !== 'row') continue
      const row = item.row
      if (previous && compareEventOrder(previous, row) >= 0) {
        throw new Error('Bundle companion input is not in event order')
      }
      previous = row
      const id = kindTagOf(row.agentType, row.data)
      if (!kinds.has(id)) kinds.set(id, { agentType: row.agentType, data: { subtype: row.data.subtype } })
      yield row
    }
  }
  try {
    intervalProjection.createSchema(projection)
    intervalProjection.apply(projection, completeRows())
    const kindsJson = kindsJsonFor(kinds.values(), intervalProjection.version, plugins)
    for (const span of intervalProjection.read(projection)) writeInterval(span)
    return kindsJson
  } finally {
    projection.close()
  }
}
