// The reads `IpcContext.readQuery` sends to the query worker in the app, run
// on this thread instead, for IPC tests that check the handler around the
// read. test/activity-query-worker.test.ts and test/search-query-worker.test.ts
// hold that the worker gives the same answers.
import { queryActivityMatchingIds, queryActivityMembers, queryActivityPage } from '../../src/core/db/activity-queries'
import { executeEventQuery } from '../../src/core/db/event-queries'
import { querySourceSessions } from '../../src/core/source-sessions'
import type { IpcContext } from '../../src/main/ipc/types'
import type { QueryParams } from '../../src/main/services/query-protocol'

export const directWorkerRead: IpcContext['readQuery'] = async (kind, params) => {
  switch (kind) {
    case 'activityPage': return queryActivityPage(params as QueryParams['activityPage']) as never
    case 'activityMembers': return queryActivityMembers(params as QueryParams['activityMembers']) as never
    case 'eventQuery': return executeEventQuery(params as QueryParams['eventQuery']) as never
    case 'sourceSessions': return querySourceSessions(params as QueryParams['sourceSessions']) as never
    default: {
      const { request, matchKey } = params as QueryParams['activityMatchingIds']
      return queryActivityMatchingIds(request, matchKey) as never
    }
  }
}
