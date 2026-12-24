import { describe, expect, it } from 'vitest'
import { createRowBuffer } from '../src/renderer/src/lib/timelineRowBuffer'
import type { RedLogEvent } from '../src/core/db/events'

const row = (id: string, timestamp: number): RedLogEvent => ({ id, timestamp }) as RedLogEvent

describe('timeline row buffer (#179)', () => {
  it('keeps the map and the sorted array in lockstep as rows arrive in any order', () => {
    const buffer = createRowBuffer()
    buffer.add([row('b', 20), row('d', 40)])
    buffer.add([row('a', 10)])
    buffer.add([row('c', 30)])
    expect(buffer.rows().map((e) => e.id)).toEqual(['a', 'b', 'c', 'd'])
    expect([...buffer.byId.current.keys()].sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('takes the newer object for an id it holds, without a second row', () => {
    const buffer = createRowBuffer()
    buffer.add([row('a', 10)])
    const newer = row('a', 10)
    buffer.add([newer])
    expect(buffer.rows()).toHaveLength(1)
    expect(buffer.byId.current.get('a')).toBe(newer)
  })

  it('publishes a copy, and reset forgets everything', () => {
    const buffer = createRowBuffer()
    buffer.add([row('a', 10)])
    const published = buffer.rows()
    expect(published).not.toBe(buffer.sorted.current)
    buffer.reset()
    expect(buffer.rows()).toEqual([])
    expect(buffer.byId.current.size).toBe(0)
    expect(published).toHaveLength(1)
  })
})
