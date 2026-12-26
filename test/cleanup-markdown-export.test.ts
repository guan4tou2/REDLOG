import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import { addExportEvent } from './helpers/export-fixtures'
import type { IpcContext } from '../src/main/ipc/types'

// Spec 081 acceptance 8 and 9, end to end in main: the cleanup plan, `deliver()`'s
// masking and withholding, and the worker's Markdown writer, through the two
// IPC calls the export dialog makes.

const CANARY = 'cnry-cleanup-0001'
let dir: string
let handlers: Map<string, (_event: unknown, ...input: any[]) => any>

// The stamp ingestEvent writes for an in-process row (ingest/stamp.ts), key
// for key; isCleanupTodo checks all of it.
let stamps = 0
const stamp = (producer = 'in-process') => ({ _ingest: { v: 1, door: 'in-process', producer, credential: null, auth: 'in-process',
  event_id: `0190a000-0000-7000-8000-${String(++stamps).padStart(12, '0')}`, target_via: 'explicit' } })
const todo = (id: string, ts: number, title: string, notes: string, producer?: string) =>
  addExportEvent('events', id, ts, { agentType: 'marker', subtype: '', targetId: 'in.test', data: { ...stamp(producer), title, notes, category: 'cleanup' } })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cleanup-md-'))
  initDB(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'operator:', '  id: op-1', 'scope:', '  targets:', '    - in.test', '  excludeTargets: []', '  personalDomains: []',
    'redaction:', '  denylist:', `    - ${CANARY}`, ''].join('\n'))
  const project = { id: 'eng-1', name: 'Acme external', path: dir, createdAt: 1, lastOpened: 1 }
  handlers = new Map()
  registerDataExportIpc({ handle: (name: string, fn: any) => handlers.set(name, fn) } as never,
    { getActiveProject: () => project, getMainWindow: () => null, getCurrentEngagementId: () => project.id, getCurrentOperatorId: () => 'op-1' } as IpcContext)
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

async function exportCleanup() {
  const resolved = await handlers.get('data:resolveExportPlan')!({}, { format: 'markdown', subset: { kind: 'cleanup', projectId: 'eng-1' } })
  expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
  const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
  expect(executed.ok, JSON.stringify(executed)).toBe(true)
  return { resolved, executed, text: fs.readFileSync(executed.artifactPath, 'utf8') }
}
const titles = (text: string): string[] => [...text.matchAll(/^### `(.*)`$/gm)].map((m) => m[1])
const record = (text: string) => JSON.parse(text.slice(text.lastIndexOf('```json\n') + 8, text.lastIndexOf('\n```')))

it('lists the to-dos in time order, masked, with the latest amendment, and nothing else (8)', async () => {
  getDB().transaction(() => {
    todo('t2', 2000, 'Remove user tmpadmin', 'created on dc01')
    todo('t1', 1000, 'Delete /var/www/html/shell.php', `uploaded with key ${CANARY}`)
    todo('t3', 3000, 'Restore sshd_config', 'PermitRootLogin was changed')
    addExportEvent('events', 'a1', 4000, { agentType: 'marker', subtype: 'amended', targetId: 'in.test', data: { ...stamp(), markerId: 't2', _causes: ['t2'], title: 'Remove users tmpadmin and tmp2' } })
    // Not on the list: an ordinary marker, a forged category, a shell row.
    addExportEvent('events', 'm1', 1500, { agentType: 'marker', subtype: '', targetId: 'in.test', data: { ...stamp(), title: 'Found admin panel', notes: '' } })
    todo('f1', 1600, 'Forged item', 'posted from outside', 'legacy')
    addExportEvent('events', 's1', 1700, { targetId: 'in.test', data: { ...stamp(), command: 'id', category: 'cleanup' } })
  })()
  const { executed, text } = await exportCleanup()
  expect(path.extname(executed.artifactPath)).toBe('.md')
  expect(text).toContain('# Cleanup to-dos: `Acme external`')
  expect(titles(text)).toEqual(['Delete /var/www/html/shell.php', 'Remove users tmpadmin and tmp2', 'Restore sshd_config'])
  expect(text).not.toContain(CANARY)
  expect(text).toContain('[REDACTED:denylist]')
  for (const absent of ['Found admin panel', 'Forged item', 'Remove user tmpadmin\n']) expect(text).not.toContain(absent)
  expect(text).toContain('1970-01-01T00:00:01.000Z, event `t1`, target `in.test`')
  expect(text).toContain('3 cleanup to-dos are listed.')
  expect(text).toContain('Nothing was withheld.')
})

it('folds amendments in the order the Inspector reads them, by stored time, not claimed time (#331 review)', async () => {
  getDB().transaction(() => {
    todo('t1', 1000, 'Delete /var/www/html/shell.php', 'first')
    // Stored first, but its clock ran ahead: ordered by timestamp it would be
    // the latest, and the file would disagree with the Inspector.
    addExportEvent('events', 'a1', 9000, { agentType: 'marker', subtype: 'amended', targetId: 'in.test', createdAt: 5000, data: { ...stamp(), markerId: 't1', _causes: ['t1'], title: 'Stored first' } })
    addExportEvent('events', 'a2', 5000, { agentType: 'marker', subtype: 'amended', targetId: 'in.test', createdAt: 6000, data: { ...stamp(), markerId: 't1', _causes: ['t1'], title: 'Stored last' } })
  })()
  const { queryMarkerAmendments } = await import('../src/core/db/event-queries')
  const inspector = queryMarkerAmendments(['t1']).map((r) => r.data.title)
  expect(inspector).toEqual(['Stored first', 'Stored last'])
  const { text } = await exportCleanup()
  expect(titles(text)).toEqual(['Stored last'])
})

it('leaves out a to-do marked not to deliver, with its amendment, and says one was withheld (8)', async () => {
  getDB().transaction(() => {
    todo('t1', 1000, 'Delete shell.php', 'n1')
    todo('t2', 2000, 'Remove tmpadmin', 'n2')
    todo('t3', 3000, 'Restore config', 'n3')
    addExportEvent('events', 'a2', 4000, { agentType: 'marker', subtype: 'amended', targetId: 'in.test', data: { ...stamp(), markerId: 't2', _causes: ['t2'], notes: 'amended secret note' } })
  })()
  expect(await handlers.get('delivery:setExcluded')!({}, 't2', true)).toBe(true)
  const { text } = await exportCleanup()
  expect(titles(text)).toEqual(['Delete shell.php', 'Restore config'])
  expect(text).not.toContain('amended secret note')
  expect(text).toContain('2 cleanup to-dos are listed.')
  expect(text).toMatch(/withheld and (is|are) not in this file/)
  expect(record(text).delivered).toBe(2)
})

it('says there are none when the project has none (8)', async () => {
  const { text } = await exportCleanup()
  expect(text).toContain('No cleanup to-dos.')
  expect(text).toContain('0 cleanup to-dos are listed.')
})

it('writes no probe from a title or a note as it was (9)', async () => {
  const probes = ['<img src=x onerror=alert(1)>', '[click](javascript:alert(1))', '![t](https://evil.test/p.png)', '# Fake heading', 'a``b```c', 'x‮evil', 'zero​width', 'ctl\u0007bell']
  getDB().transaction(() => { probes.forEach((p, i) => todo(`p${i}`, 1000 + i, p, p)) })()
  const { text } = await exportCleanup()
  const body = text.slice(text.indexOf('## Cleanup to-dos'), text.indexOf('## Delivery'))
  // What a Markdown reader renders as markup: every line outside a fence, with
  // each heading's inline code taken out. No probe may be left there.
  const outside: string[] = []
  let fence: string | null = null
  for (const line of body.split('\n')) {
    const tick = /^(`{3,})/.exec(line)?.[1]
    if (fence) { if (line === fence) fence = null; continue }
    if (tick) { fence = tick; continue }
    const heading = /^### (`+)( ?)(.*)\2\1$/.exec(line)
    if (line.startsWith('### ')) expect(heading, line).not.toBeNull()
    outside.push(heading ? '### ' : line)
  }
  expect(fence).toBeNull()
  const markup = outside.join('\n')
  for (const probe of ['<img', 'javascript:', '![t]', '# Fake', '\u202E', '\u200B', '\u0007']) expect(markup).not.toContain(probe)
  // In the headings themselves, the invisible and control characters are gone.
  for (const raw of ['\u202E', '\u200B', '\u0007']) expect(titles(text).join('')).not.toContain(raw)
  expect(titles(text)).toHaveLength(probes.length)
})

it('refuses the cleanup subset in any format but Markdown, and with a reading', async () => {
  for (const request of [
    { format: 'json', subset: { kind: 'cleanup', projectId: 'eng-1' } },
    { format: 'markdown', subset: { kind: 'cleanup', projectId: 'eng-1' }, transcriptMode: 'full' },
    { format: 'markdown', subset: { kind: 'cleanup', projectId: 'other' } }
  ]) {
    const resolved = await handlers.get('data:resolveExportPlan')!({}, request)
    expect(resolved.ok, JSON.stringify(request)).toBe(false)
  }
})
