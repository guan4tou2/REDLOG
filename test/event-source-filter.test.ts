import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initDB, closeDB } from '../src/core/db/index'
import { queryEvents, queryHttpFlowPage } from '../src/core/db/events'
import { addExportEvent } from './helpers/export-fixtures'
import { EVENT_SOURCES, sourceAgentTypes, sourceHoldsAgentType } from '../src/core/event-source'

// UI v2 source chips: an EventFilter's `source` is read by the one filter
// evaluator (appendEventFilter), so every reader of a filter agrees on it.
let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-source-'))
  initDB(dir)
  let ts = 1000
  for (const agentType of ['shell', 'scanner', 'browser', 'agent', 'marker', 'dns', 'file_transfer', 'system']) {
    addExportEvent('events', `c-${agentType}`, ts++, { agentType, subtype: 'x' })
    addExportEvent('events_logged', `l-${agentType}`, ts++, { agentType, subtype: 'x' })
  }
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

const types = (source: string): string[] =>
  [...new Set(queryEvents({ source, limit: 1000 }).map((e) => e.agentType))].sort()

describe('the source filter', () => {
  it('keeps each chip\'s agent types, in both tiers', () => {
    expect(types('command')).toEqual(['shell'])
    expect(types('browser')).toEqual(['browser', 'scanner'])
    expect(types('ai')).toEqual(['agent'])
    expect(types('marker')).toEqual(['marker'])
    expect(queryEvents({ source: 'command', limit: 1000 }).map((e) => e.id).sort()).toEqual(['c-shell', 'l-shell'])
  })

  it('gives Other every type no chip names, so a new type is not lost', () => {
    expect(types('other')).toEqual(['dns', 'file_transfer', 'system'])
    const named = EVENT_SOURCES.filter((s) => s !== 'other').flatMap((s) => [...types(s)])
    expect([...named, ...types('other')].sort()).toEqual([...new Set(queryEvents({ limit: 1000 }).map((e) => e.agentType))].sort())
    expect(sourceAgentTypes('other')).toMatchObject({ notIn: expect.arrayContaining(['shell', 'scanner', 'agent', 'marker']) })
  })

  it('matches nothing for a value it does not know, rather than everything', () => {
    expect(queryEvents({ source: 'everything', limit: 1000 })).toEqual([])
  })
})

describe('the source filter on the HTTP page (#346 review)', () => {
  it('keeps the proxy\'s flows for Browser and none for a chip without `scanner`', () => {
    addExportEvent('events_logged', 'h1', 5000, { agentType: 'scanner', subtype: 'http_request_start', data: { flow_id: 'f1', method: 'GET', url: 'https://in.test/', host: 'in.test' } })
    expect(queryHttpFlowPage({ limit: 10 }).items.length).toBeGreaterThan(0)
    expect(queryHttpFlowPage({ source: 'browser', limit: 10 }).items.length).toBeGreaterThan(0)
    for (const source of ['command', 'ai', 'marker', 'other', 'nonsense']) expect(queryHttpFlowPage({ source, limit: 10 }).items, source).toEqual([])
  })

  it('says which chips hold a type', () => {
    expect(sourceHoldsAgentType('browser', 'scanner')).toBe(true)
    expect(sourceHoldsAgentType('other', 'dns')).toBe(true)
    expect(sourceHoldsAgentType('other', 'scanner')).toBe(false)
    expect(sourceHoldsAgentType('nonsense', 'scanner')).toBe(false)
  })
})
