import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeDB, initDB } from '../../src/core/db/index'
import { queryEventById } from '../../src/core/db/events'
import { deliver, deliveryContext, type DeliverableRow, type DeliveryRequest } from '../../src/core/delivery/deliver'
import { questionGroups } from '../../src/core/delivery/groups'
import { parseMark } from '../../src/core/delivery/selectors'
import { deliveryOf } from '../../src/core/delivery/state'
import type { DeliveryRule, DeliveryRules } from '../../src/core/delivery/rules'
import { requestForRows } from '../../src/core/delivery/read-answer'
import { buildExportPlan, validateExportSources } from '../../src/core/export-planning'
import { executeExportTask } from '../../src/core/export-task'
import { addExportEvent } from '../helpers/export-fixtures'

const host = 'customer.example'
const scope = { targets: [host], excludeTargets: [], personalDomains: [] }
const withhold = (id: string, match: DeliveryRule['match'], since = 100): DeliveryRule =>
  ({ id, match, action: 'withhold', since, salt: 'rule-test-salt' })
const machine = withhold('global', { kind: 'host', pattern: host })
const local = withhold('local', { kind: 'path', pattern: '/a/b' })

function row(id: string, data: DeliverableRow['data'] = {}, targetId: string | null = null): DeliverableRow {
  return {
    id, timestamp: 1, createdAt: 100, engagementId: 'eng-1', sessionId: 's', agentType: 'shell',
    targetId, tier: 'chained', data: { subtype: 'command_start', _ingest: { target_via: targetId ? 'explicit' : 'none' }, ...data }
  }
}

function request(rows: DeliverableRow[], rules: DeliveryRules): DeliveryRequest<DeliverableRow> {
  return { rows, snapshot: rows, scope, rules, marks: [], includeOutOfScope: false, isCleared: () => false, replacementsOf: () => ({}) }
}

describe('delivery rule decisions', () => {
  it('asks when a machine exclusion conflicts with scope and lets an explicit answer win', () => {
    const matched = row('matched', {}, host)
    const draft = request([matched], { project: [], machine: [machine] })
    expect(deliveryOf(matched, deliveryContext(draft))).toEqual({
      state: 'ask', reason: 'rule-scope-conflict', ruleId: 'global', ruleLabel: host, scopeEntry: host
    })
    expect(questionGroups(draft)).toMatchObject([{ key: 'rule:global', ids: ['matched'], conflict: { ruleLabel: host, scopeEntries: [host] } }])
    draft.marks = [parseMark({ v: 1, decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: ['matched'] } }, 1)]
    expect(deliveryOf(matched, deliveryContext(draft))).toEqual({ state: 'deliver', reason: 'answer' })
  })

  it('lets a project exclusion win and flags a project allow against a machine exclusion', () => {
    const matched = row('matched', { cwd: '/a/b' }, host)
    const allow: DeliveryRule = { id: 'allow', action: 'deliver', since: 100, match: { kind: 'host', pattern: host } }
    const draft = request([matched], { project: [local, allow], machine: [machine] })
    expect(deliveryOf(matched, deliveryContext(draft))).toEqual({ state: 'withhold', reason: 'operator-excluded' })
    draft.rules = { project: [allow], machine: [machine] }
    expect(deliveryOf(matched, deliveryContext(draft))).toMatchObject({ state: 'ask', reason: 'rule-scope-conflict', scopeEntry: 'allow' })
    draft.rules = { project: [allow], machine: [] }
    expect(deliveryOf(matched, deliveryContext(draft))).toEqual({ state: 'deliver', reason: 'rule' })
  })

  it('withholds an out-of-scope machine exclusion even when the export includes scope outsiders', () => {
    const outside = row('matched', {}, 'outer.example')
    const draft = request([outside], { project: [], machine: [withhold('outside', { kind: 'host', pattern: 'outer.example' })] })
    draft.includeOutOfScope = true
    expect(deliveryOf(outside, deliveryContext(draft))).toEqual({ state: 'withhold', reason: 'operator-excluded' })
  })

  it('uses stored time, segment boundaries and the producer when matching a directory', () => {
    const parent = row('parent', { cwd: '/a/b' })
    const child = row('child', { cwd: '/a/b/child' })
    const sibling = row('sibling', { cwd: '/a/bc' })
    const old = { ...parent, id: 'old', timestamp: 1_000, createdAt: 99 }
    const remote = row('remote', { cwd: '/a/b', _ingest: { producer: 'remote:host', target_via: 'none' } })
    const draft = request([parent, child, sibling, old, remote], { project: [local], machine: [] })
    const context = deliveryContext(draft)
    expect([parent, child, sibling, old, remote].map(r => deliveryOf(r, context).state)).toEqual(['withhold', 'withhold', 'ask', 'ask', 'ask'])
  })

  it('applies a command glob to the operation and preserves an explicit answer on one row', () => {
    const start = row('start', { command: 'cat /tmp/private.txt', command_id: 'one' })
    const output = row('output', { subtype: 'command_output', command_id: 'one' })
    const draft = request([start, output], { project: [withhold('glob', { kind: 'command', pattern: 'cat *' })], machine: [] })
    expect([...deliver(draft)].filter(item => item.kind === 'stub')).toHaveLength(2)
    draft.marks = [parseMark({ v: 1, decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: ['output'] } }, 1)]
    expect([...deliver(draft)].map(item => item.kind)).toEqual(['stub', 'row', 'summary'])
  })
})

describe('configured delivery rules', () => {
  let dir: string
  let machineFile: string
  let project: { id: string; name: string; path: string; createdAt: number; lastOpened: number }
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-delivery-rules-'))
    vi.spyOn(os, 'homedir').mockReturnValue(dir)
    initDB(dir)
    project = { id: 'eng-1', name: 'Rules', path: dir, createdAt: 1, lastOpened: 1 }
    fs.mkdirSync(path.join(dir, '.redlog'))
    machineFile = path.join(dir, '.redlog', 'delivery-exclude-rules.json')
    fs.writeFileSync(path.join(dir, 'config.yaml'), JSON.stringify({ scope: { targets: [host] }, delivery: { rules: [local] } }))
    addExportEvent('events', 'excluded', 110, { targetId: host, data: { cwd: '/a/b/private', _ingest: { target_via: 'explicit' } } })
    addExportEvent('events', 'open', 120, { targetId: host, data: { cwd: '/a/bc', _ingest: { target_via: 'explicit' } } })
  })
  afterEach(() => {
    closeDB()
    vi.restoreAllMocks()
    fs.rmSync(dir, { force: true, recursive: true })
  })

  it('applies project rules in file plans and API closure reads and keeps policy text out of the JSON delivery', () => {
    const plan = buildExportPlan(project, { format: 'json' })
    expect(plan.selectedEventIds).toEqual(['open'])
    expect(plan.delivery.withheld.operatorExcluded).toBe(1)
    const read = requestForRows([queryEventById('excluded')!, queryEventById('open')!], scope)
    expect([...deliver(read)].filter(item => item.kind === 'row').map(item => item.row.id)).toEqual(['open'])
    const file = path.join(dir, 'artifact.json')
    const fd = fs.openSync(file, 'w')
    try { executeExportTask({ kind: 'events', project, plan, format: 'json', outDir: dir, file, fd, metadata: null }) }
    finally { fs.closeSync(fd) }
    const artifact = fs.readFileSync(file, 'utf8')
    expect(JSON.parse(artifact).events.map((event: { id: string }) => event.id)).toEqual(['open'])
    expect(artifact).not.toContain('/a/b/private')
    expect(artifact).not.toContain('rule-test-salt')
    expect(JSON.parse(artifact)).not.toHaveProperty('questions')
  })

  it('invalidates an approved plan when machine policy changes and rejects corrupt policy', () => {
    const plan = buildExportPlan(project, { format: 'json' })
    fs.writeFileSync(machineFile, JSON.stringify([machine]))
    expect(validateExportSources(project, plan)).toMatchObject({ ok: false, error: 'policy-changed' })
    expect(buildExportPlan(project, { format: 'json' }).questions).toMatchObject([{ key: 'rule:global', ids: ['open'] }])
    fs.writeFileSync(machineFile, '{broken')
    expect(() => buildExportPlan(project, { format: 'json' })).toThrow('invalid machine delivery rules')
  })
})
