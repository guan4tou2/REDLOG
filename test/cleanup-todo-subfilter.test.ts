// UI v2 §13.7: the Markers chip's sub-filter "cleanup to-dos". It reaches the
// query only together with the Markers source, and its condition is named.
import { describe, it, expect } from 'vitest'
import { toEventFilter, conditionLabels, type SharedFilter } from '../src/renderer/src/lib/FilterContext'

const base: SharedFilter = { targetId: null, agentType: null, timeRange: null, inScopeOnly: false, hidePersonal: false, tier: 'all' }
const t = (key: string): string => key

describe('the cleanup to-do sub-filter', () => {
  it('reaches the query with the Markers source', () => {
    expect(toEventFilter({ ...base, source: 'marker', cleanupTodo: true })).toEqual({ source: 'marker', cleanupTodo: true })
  })
  it('never reaches the query without it', () => {
    expect(toEventFilter({ ...base, source: 'command', cleanupTodo: true })).toEqual({ source: 'command' })
    expect(toEventFilter({ ...base, cleanupTodo: true })).toEqual({})
  })
  it('names the narrower condition', () => {
    expect(conditionLabels({ ...base, source: 'marker', cleanupTodo: true }, t).source).toBe('activity.sourceLabel: filter.source.cleanupTodo')
    expect(conditionLabels({ ...base, source: 'marker' }, t).source).toBe('activity.sourceLabel: filter.source.marker')
  })
})
