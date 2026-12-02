import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { describeEventContent } from '../src/core/evidence-content'

// The content list of a marked row is one terminal stream; an unmarked row
// with both streams keeps both entries (#849).

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-merged-')); initDB(dir) })
afterEach(() => { closeHttpBodyIndex(); closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })
function event(id: string, data: Record<string, unknown>, subtype = 'command_end'): void {
  getDB().prepare(`INSERT INTO events (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at,hash) VALUES (?,1,'project','capture','operator','shell',?,'host',?,1,'hash')`).run(id, subtype, JSON.stringify(data))
}
const fields = (id: string) => {
  const r = describeEventContent('project', id)
  if (!r.ok) throw new Error(r.message)
  return r.value
}

describe('describeEventContent for a merged terminal stream', () => {
  it('lists one stdout entry marked merged and no stderr entry', () => {
    event('m', { command: 'x', stdout: 'a\nc\nb\n', stdout_bytes: 6, stdout_stderr: 'merged' })
    const list = fields('m')
    expect(list.map(d => d.field)).toContain('stdout')
    expect(list.find(d => d.field === 'stdout')).toMatchObject({ status: 'available', bytes: 6, merged: true })
    expect(list.some(d => d.field === 'stderr')).toBe(false)
  })
  it('lists no stderr entry for a marked row with nothing printed', () => {
    event('m0', { command: 'true', stdout: '', stdout_bytes: 0, stdout_stderr: 'merged' })
    const list = fields('m0')
    expect(list.find(d => d.field === 'stdout')).toMatchObject({ status: 'available', bytes: 0, merged: true })
    expect(list.some(d => d.field === 'stderr')).toBe(false)
  })
  it('lists both streams, unmerged, for an unmarked row', () => {
    event('u', { command: 'x', stdout: 'a\n', stderr: 'b\n' })
    const list = fields('u')
    expect(list.find(d => d.field === 'stdout')?.merged).toBeUndefined()
    expect(list.find(d => d.field === 'stderr')).toMatchObject({ status: 'available', bytes: 2 })
  })
  it('still lists the not-captured stderr entry of an unmarked row with only stdout', () => {
    event('u1', { command: 'x', stdout: 'a\n' })
    const list = fields('u1')
    expect(list.find(d => d.field === 'stderr')).toMatchObject({ status: 'not-captured' })
    expect(list.find(d => d.field === 'stdout')?.merged).toBeUndefined()
  })
})
