import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import { addExportEvent } from './helpers/export-fixtures'
import type { IpcContext } from '../src/main/ipc/types'

// UI v2 C3.4 (PR B): the events picked by hand, and a selection of events, as
// a Markdown file, end to end in main: the plan, `deliver()`'s masking and
// withholding, and the worker's Markdown writer, through the two IPC calls the
// export sheet makes. The parity cases export the same plan request as JSON
// and as Markdown and hold them to the same delivery: the same rows, the same
// masking, the same rows withheld.

const CANARY = 'cnry-events-md-0001'
let dir: string
let handlers: Map<string, (_event: unknown, ...input: any[]) => any>

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-events-md-'))
  initDB(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'operator:', '  id: op-1', 'scope:', '  targets:', '    - in.test', '  excludeTargets: []', '  personalDomains: []',
    'redaction:', '  denylist:', `    - ${CANARY}`, ''].join('\n'))
  const project = { id: 'eng-1', name: 'Acme external', path: dir, createdAt: 1, lastOpened: 1 }
  handlers = new Map()
  registerDataExportIpc({ handle: (name: string, fn: any) => handlers.set(name, fn) } as never,
    { getActiveProject: () => project, getMainWindow: () => null, getCurrentEngagementId: () => project.id, getCurrentOperatorId: () => 'op-1' } as IpcContext)
  // In scope, so `deliver` lets them out (the target was given, not guessed).
  const at = { _ingest: { target_via: 'explicit' } }
  getDB().transaction(() => {
    addExportEvent('events', 'c1', 1000, { agentType: 'shell', subtype: 'command_end', targetId: 'in.test', data: { ...at, command: `curl -H 'X-Key: ${CANARY}' https://in.test/`, exit_code: 0, stdout: 'ok' } })
    addExportEvent('events', 'm1', 2000, { agentType: 'marker', subtype: '', targetId: 'in.test', data: { ...at, title: 'Admin panel found', notes: `token ${CANARY} in page source` } })
    addExportEvent('events_logged', 'h1', 3000, { agentType: 'scanner', subtype: 'http_request_start', targetId: 'in.test', data: { ...at, flow_id: 'f1', method: 'GET', url: 'https://in.test/admin', http_version: 'HTTP/1.1', request_headers: { authorization: 'Bearer secret-header' } } })
    addExportEvent('events_logged', 'h2', 3100, { agentType: 'scanner', subtype: 'http_response', targetId: 'in.test', data: { ...at, flow_id: 'f1', url: 'https://in.test/admin', status: 200, http_version: 'HTTP/1.1', response_body_preview: 'secret-body' } })
    addExportEvent('events', 'u1', 4000, { agentType: 'shell', subtype: 'command_end', targetId: 'in.test', data: { ...at, command: 'whoami', exit_code: 0 } })
  })()
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

const picked = (ids: string[]) => ({ kind: 'picked', projectId: 'eng-1', eventIds: ids })
const selection = { kind: 'selection', projection: 'events', filter: {} }

async function exportAs(format: 'markdown' | 'json', subset: object) {
  const resolved = await handlers.get('data:resolveExportPlan')!({}, { format, subset })
  expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
  const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
  expect(executed.ok, JSON.stringify(executed)).toBe(true)
  return { resolved, executed, text: fs.readFileSync(executed.artifactPath, 'utf8') }
}
/** Both plans resolved before either runs: a finished export seals itself
 *  with a row of its own, which a selection resolved after it would hold. */
async function exportBoth(subset: object) {
  const resolve = async (format: string) => {
    const resolved = await handlers.get('data:resolveExportPlan')!({}, { format, subset })
    expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
    return resolved
  }
  const plans = { md: await resolve('markdown'), json: await resolve('json') }
  const run = async (resolved: { plan: { id: string } }) => {
    const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
    expect(executed.ok, JSON.stringify(executed)).toBe(true)
    return { resolved, text: fs.readFileSync(executed.artifactPath, 'utf8') }
  }
  return { md: await run(plans.md), json: await run(plans.json) }
}
/** The delivery record the Markdown file closes with, and the JSON file's. */
const mdRecord = (text: string) => JSON.parse(text.slice(text.lastIndexOf('```json\n') + 8, text.lastIndexOf('\n```')))
const jsonRecord = (text: string) => JSON.parse(text).delivery
const eventIds = (text: string): string[] => [...text.matchAll(/event `([^`]+)`/g)].map((m) => m[1])

describe('the picked events as Markdown', () => {
  it('lists the picked rows, masked, each traced to its event, and nothing else', async () => {
    const { executed, text } = await exportAs('markdown', picked(['m1', 'c1', 'h1']))
    expect(path.extname(executed.artifactPath)).toBe('.md')
    expect(text).toContain('# Events: `Acme external`')
    expect(text).toContain('The events picked by hand.')
    expect(eventIds(text).sort()).toEqual(['c1', 'h1', 'm1'])
    expect(text).not.toContain('whoami')
    expect(text).not.toContain(CANARY)
    expect(text).toContain('[REDACTED:denylist]')
    expect(text).toContain('### Marker: `Admin panel found`')
    expect(text).toContain('### Command')
    expect(text).toContain('GET https://in.test/admin HTTP/1.1')
    // An HTTP exchange gives its request line, never its headers.
    expect(text).not.toContain('secret-header')
    expect(text).toContain('3 events are listed.')
    expect(text).toContain('Nothing was withheld.')
  })

  it('leaves out a picked row marked not to deliver, and says one was withheld', async () => {
    expect(await handlers.get('delivery:setExcluded')!({}, 'm1', true)).toBe(true)
    const { text } = await exportAs('markdown', picked(['m1', 'c1']))
    expect(eventIds(text)).toEqual(['c1'])
    expect(text).not.toContain('Admin panel found')
    expect(text).toContain('1 event is listed.')
    expect(text).toMatch(/1 row was withheld and is not in this file/)
    expect(mdRecord(text).delivered).toBe(1)
  })

  it('delivers what the JSON export of the same pick delivers: rows, masking and withholding (parity)', async () => {
    expect(await handlers.get('delivery:setExcluded')!({}, 'u1', true)).toBe(true)
    const ids = ['c1', 'm1', 'h1', 'h2', 'u1']
    const { md, json } = await exportBoth(picked(ids))
    const a = mdRecord(md.text)
    const b = jsonRecord(json.text)
    // The whole delivery record: counts, the rows withheld and why, how many
    // values were masked, the tiers and the marks.
    expect(a).toEqual(b)
    expect(a.delivered).toBeGreaterThan(0)
    expect(eventIds(md.text).sort()).toEqual((JSON.parse(json.text).events as Array<{ id: string }>).map((e) => e.id).sort())
    expect(a.redacted).toBeGreaterThan(0)
    for (const text of [md.text, json.text]) expect(text).not.toContain(CANARY)
  })
})

describe('a selection of events as Markdown', () => {
  it('lists the rows of the selection, and says where they came from', async () => {
    const { text } = await exportAs('markdown', selection)
    expect(text).toContain('The events of the selection the export was made from.')
    expect(eventIds(text)).toEqual(expect.arrayContaining(['c1', 'm1', 'u1']))
    expect(text).not.toContain(CANARY)
  })

  it('delivers what the JSON export of the same selection delivers (parity)', async () => {
    expect(await handlers.get('delivery:setExcluded')!({}, 'c1', true)).toBe(true)
    const { md, json } = await exportBoth(selection)
    const a = mdRecord(md.text)
    const b = jsonRecord(json.text)
    // The whole delivery record: counts, the rows withheld and why, how many
    // values were masked, the tiers and the marks.
    expect(a).toEqual(b)
    expect(a.delivered).toBeGreaterThan(0)
    expect(eventIds(md.text).sort()).toEqual((JSON.parse(json.text).events as Array<{ id: string }>).map((e) => e.id).sort())
    expect(md.text).not.toContain('curl')
  })
})

it('refuses a reading with the picked events or a selection, and Markdown of any other subset but a session or the cleanup list', async () => {
  for (const request of [
    { format: 'markdown', subset: picked(['c1']), transcriptMode: 'full' },
    { format: 'markdown', subset: selection, transcriptMode: 'commands' },
    { format: 'markdown', subset: { kind: 'all' } },
    { format: 'markdown', subset: { kind: 'time-range', since: 0, before: 10_000 } }
  ]) {
    const resolved = await handlers.get('data:resolveExportPlan')!({}, request)
    expect(resolved.ok, JSON.stringify(request)).toBe(false)
  }
})

describe('the security review follow-ups (#449)', () => {
  it('masks a denylisted word in the project name the heading names', async () => {
    const named = new Map<string, (_event: unknown, ...input: any[]) => any>()
    const project = { id: 'eng-1', name: `Acme ${CANARY}`, path: dir, createdAt: 1, lastOpened: 1 }
    registerDataExportIpc({ handle: (name: string, fn: any) => named.set(name, fn) } as never,
      { getActiveProject: () => project, getMainWindow: () => null, getCurrentEngagementId: () => project.id, getCurrentOperatorId: () => 'op-1' } as IpcContext)
    const resolved = await named.get('data:resolveExportPlan')!({}, { format: 'markdown', subset: picked(['m1']) })
    const executed = await named.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
    const text = fs.readFileSync(executed.artifactPath, 'utf8')
    expect(text).toContain('# Events: `Acme [REDACTED:denylist]`')
    expect(text).not.toContain(CANARY)
  })

  it('names no chain head in the delivery record of a subset, in Markdown, JSON and NDJSON alike; the whole project keeps it', async () => {
    for (const subset of [picked(['c1', 'm1']), selection]) {
      for (const format of ['markdown', 'json', 'ndjson'] as const) {
        const { text } = await exportAs(format as 'markdown', subset)
        const record = format === 'markdown' ? mdRecord(text) : format === 'json' ? jsonRecord(text) : JSON.parse(text.trim().split('\n').at(-1)!)._delivery
        expect(record.basis, `${format} ${(subset as { kind: string }).kind}`).toBeDefined()
        expect(record.basis.chainHead, `${format} ${(subset as { kind: string }).kind}`).toBeNull()
      }
    }
    const whole = jsonRecord((await exportAs('json', { kind: 'all' })).text)
    expect(whole.basis.chainHead).toEqual({ id: expect.any(String), hash: expect.any(String) })
    // The local seal of each exported file names what the file names.
    const seals = (getDB().prepare("SELECT data FROM events WHERE json_extract(data, '$.subtype') = 'export_sealed' ORDER BY timestamp, rowid").all() as Array<{ data: string }>)
      .map((r) => JSON.parse(r.data).delivery.basis.chainHead)
    expect(seals.length).toBe(7)
    expect(seals.slice(0, 6)).toEqual(Array(6).fill(null))
    expect(seals[6]).toEqual(whole.basis.chainHead)
  })

  it('writes a row whose time is not a time as `invalid time`, and the export goes on', async () => {
    getDB().transaction(() => {
      addExportEvent('events', 'bad-time', 9e15, { agentType: 'marker', subtype: '', targetId: 'in.test', data: { _ingest: { target_via: 'explicit' }, title: 'Odd clock' } })
    })()
    const { text } = await exportAs('markdown', picked(['bad-time', 'm1']))
    expect(text).toContain('invalid time, event `bad-time`')
    expect(eventIds(text).sort()).toEqual(['bad-time', 'm1'])
  })
})
