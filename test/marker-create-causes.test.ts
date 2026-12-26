// #225: a mark that cites a step carries the step's events and target. The
// cited events are not touched. A new mark carries no severity, and a category
// only when the operator chose the cleanup type (Spec 081).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({}))

import { initDB, closeDB } from '../src/core/db/index'
import { insertEvent, queryEventById, getEventCount } from '../src/core/db/events'
import { _resetIngest } from '../src/core/ingest'
import { registerMarkersIpc } from '../src/main/ipc/markers'
import { createContentAnchor, describeEventContent } from '../src/core/evidence-content'
import type { IpcContext } from '../src/main/ipc/types'

type Handler = (_e: unknown, ...args: unknown[]) => unknown

describe('marker:create with causes', () => {
  let dir: string
  let handlers: Map<string, Handler>
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-marker-causes-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'), 'engagement:\n  id: eng-1\noperator:\n  id: op-1\n')
    initDB(dir)
    _resetIngest()
    handlers = new Map()
    const ctx = { getSelectedTarget: () => null, getActiveProject: () => ({ id: 'eng-1', name: 'T', path: dir, createdAt: 1, lastOpened: 1 }) } as unknown as IpcContext
    registerMarkersIpc({ handle: (n: string, fn: Handler) => handlers.set(n, fn) } as never, ctx, {} as never)
  })
  afterEach(() => {
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('stores the cited events and the step target, leaving the step as it was', () => {
    const step = insertEvent('shell', { subtype: 'command_end', command: 'whoami', stdout: 'root' }, { engagementId: 'eng-1', operatorId: 'op-1', targetId: '10.0.0.5' })!
    const before = JSON.stringify(queryEventById(step.id))
    const marker = handlers.get('marker:create')!({}, {
      title: 'Key step: whoami', atTimestamp: step.timestamp,
      causes: [step.id, 42, step.id], targetId: '10.0.0.5'
    }) as { id: string; targetId: string | null; data: Record<string, unknown> }
    expect(marker.data._causes).toEqual([step.id])
    expect(marker.targetId).toBe('10.0.0.5')
    expect(JSON.stringify(queryEventById(step.id))).toBe(before)
  })

  it('creates a plain marker unchanged when no causes are given', () => {
    const marker = handlers.get('marker:create')!({}, { title: 'note' }) as { data: Record<string, unknown> }
    expect(marker.data._causes).toBeUndefined()
  })

  it('writes a row with neither severity nor category, and ignores a severity a caller sends', () => {
    const create = handlers.get('marker:create')!
    // A category other than Spec 081's one value is refused, not dropped
    // (test/cleanup-marker.test.ts).
    expect(() => create({}, { title: 'sent', category: 'key_step' })).toThrow('invalid-category')
    for (const input of [{ title: 'plain' }, { title: 'sent', severity: 'critical' }]) {
      const marker = create({}, input) as { id: string; data: Record<string, unknown> }
      const stored = queryEventById(marker.id)!.data
      expect(Object.keys(marker.data)).not.toContain('severity')
      expect(Object.keys(marker.data)).not.toContain('category')
      expect(Object.keys(stored)).not.toContain('severity')
      expect(Object.keys(stored)).not.toContain('category')
    }
  })
  it('verifies fragment ownership and digest before writing a marker, retaining only canonical metadata',()=>{
    const step=insertEvent('shell',{subtype:'command_end',stdout:'safe snippet'},{engagementId:'eng-1',operatorId:'op-1'})!
    const fields=describeEventContent('eng-1',step.id)
    if(!fields.ok)throw new Error(fields.message)
    const anchor=createContentAnchor({ref:fields.value.find(f=>f.field==='stdout')!.ref!,start:0,end:4})
    if(!anchor.ok)throw new Error(anchor.message)
    const create=handlers.get('marker:create')!
    const marker=create({},{title:'fragment',contentAnchor:{...anchor.value,excerpt:'not evidence',ref:{...anchor.value.ref,extra:'not evidence'}}}) as {data:Record<string,unknown>}
    expect(marker.data.contentAnchor).toEqual(anchor.value)
    expect(marker.data._causes).toEqual([step.id])
    const count=getEventCount()
    expect(()=>create({},{contentAnchor:{...anchor.value,sha256:'0'.repeat(64)}})).toThrow('digest')
    expect(()=>create({},{contentAnchor:{...anchor.value,ref:{...anchor.value.ref,projectId:'foreign'}}})).toThrow('project')
    expect(getEventCount()).toBe(count)
  })
})
