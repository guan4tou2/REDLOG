import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindDBEngagement, closeDB, getDB, initDB } from '../../src/core/db/index'
import { queryEvents } from '../../src/core/db/events'
import { addDeliveryRule, deliveryRuleList, reconcileDeliveryRules, removeDeliveryRule } from '../../src/core/delivery/rule-changes'
import { buildExportPlan } from '../../src/core/export-planning'
import { executeExportTask } from '../../src/core/export-task'
import { loadConfig } from '../../src/core/config'
import { addExportEvent } from '../helpers/export-fixtures'

const who = { engagementId: 'eng-1', operatorId: 'op-1' }
const readAudit = () => queryEvents({ agentType: 'system', limit: -1 }).filter(event => event.data.subtype === 'delivery_rule')
const marks = () => queryEvents({ agentType: 'system', limit: -1 }).filter(event => event.data.subtype === 'delivery_mark')

describe('audit, recovery and batching for delivery rule changes', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-rule-changes-'))
    vi.spyOn(os, 'homedir').mockReturnValue(dir)
    fs.writeFileSync(path.join(dir, 'config.yaml'), 'engagement: { id: eng-1 }\n')
    initDB(dir)
    bindDBEngagement(who.engagementId)
  })
  afterEach(() => {
    closeDB()
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('links 5,001 matching old rows with one batch, and hashes a 32-byte project salt', () => {
    const privatePath = '/sensitive/project'
    getDB().transaction(() => {
      for (let i = 0; i < 5_001; i++) addExportEvent('events_logged', 'e-' + i, 1, { data: { cwd: privatePath } })
      addExportEvent('events_logged', 'neighbor', 1, { data: { cwd: privatePath + '-other' } })
    })()
    expect(addDeliveryRule({ kind: 'path', pattern: privatePath }, 'withhold', 'project', [], who)).toEqual({ marks: 2 })
    const rule = loadConfig(dir).delivery!.rules[0]
    const digest = createHash('sha256').update(Buffer.from(rule.salt!, 'hex')).update(privatePath).digest('hex')
    expect(rule.salt).toMatch(/^[a-f0-9]{64}$/)
    expect(readAudit()[0].data.pattern_salted_sha256).toBe(digest)
    const selector = marks().map(event => event.data.selector as { batch: string; ids: string[] })
    expect(selector.map(s => s.ids.length).sort((a, b) => a - b)).toEqual([1, 5_000])
    expect(new Set(selector.map(s => s.batch)).size).toBe(1)
    expect(selector[0].batch).toBeTruthy()
    expect(selector.flatMap(s => s.ids)).not.toContain('neighbor')
    expect(JSON.stringify(readAudit())).not.toContain(privatePath)
    expect(JSON.stringify(readAudit())).not.toContain(rule.salt)
  })

  it('leaves ordinary delivered text that happens to mention a rule pattern', () => {
    const pattern = '/fixture-private-path'
    addDeliveryRule({ kind: 'path', pattern }, 'withhold', 'project', [], who)
    addExportEvent('events', 'mention', 1, {
      agentType: 'marker', subtype: 'bookmark', data: { title: 'Related: ' + pattern }
    })
    const project = { id: who.engagementId, name: 'Fixture', path: dir, createdAt: 1, lastOpened: 1 }
    const plan = buildExportPlan(project, { format: 'json' })
    const file = path.join(dir, 'artifact.json')
    const fd = fs.openSync(file, 'w')
    try { executeExportTask({ kind: 'events', project, plan, format: 'json', outDir: dir, file, fd, metadata: null }) }
    finally { fs.closeSync(fd) }
    const artifact = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(artifact.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'mention', data: expect.objectContaining({ title: 'Related: ' + pattern }) })
    ]))
  })

  it('leaves the marks and reconciles an interrupted add when the project opens again', () => {
    addExportEvent('events_logged', 'old', 1, { data: { cwd: '/private' } })
    const accessSync = fs.accessSync
    const fail = vi.spyOn(fs, 'accessSync').mockImplementation((file, mode) => {
      if (file === path.join(dir, 'config.yaml')) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      return accessSync(file, mode)
    })
    expect(() => addDeliveryRule({ kind: 'path', pattern: '/private' }, 'withhold', 'project', [], who)).toThrow('denied')
    fail.mockRestore()
    expect(marks()).toHaveLength(1)
    expect(deliveryRuleList()).toEqual([])
    expect(readAudit().map(event => event.data.op)).toEqual(['add'])
    reconcileDeliveryRules(who)
    reconcileDeliveryRules(who)
    expect(readAudit().map(event => event.data.op)).toEqual(['remove', 'add'])
    expect(marks()).toHaveLength(1)
  })

  it('records the machine exclusion in another project when it opens, without backfilling that project', () => {
    addDeliveryRule({ kind: 'command', pattern: 'cat' }, 'withhold', 'machine', [], who)
    const rule = deliveryRuleList()[0]
    closeDB()
    const other = path.join(dir, 'second')
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(other, 'config.yaml'), 'engagement: { id: eng-2 }\n')
    initDB(other)
    bindDBEngagement('eng-2')
    addExportEvent('events_logged', 'old', 1, { data: { command: 'cat memo' } })
    const second = { ...who, engagementId: 'eng-2' }
    reconcileDeliveryRules(second)
    reconcileDeliveryRules(second)
    expect(readAudit().map(event => event.data.op)).toEqual(['add'])
    expect(marks()).toHaveLength(0)
    expect(removeDeliveryRule(rule.id, 'machine', second)).toBe(true)
    expect(deliveryRuleList()).toEqual([])
    expect(readAudit().map(event => event.data.op)).toEqual(['remove', 'add'])
  })
})
