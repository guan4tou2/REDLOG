import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import { scrubOperatorPii } from '../src/core/delivery/pii'
import { addExportEvent as addRawEvent, addScopeVersion } from './helpers/export-fixtures'
import type { IpcContext } from '../src/main/ipc/types'

// Golden hashes of the bytes the pre-worker path (selection, redaction and
// digest on the main thread, rows posted to a writer worker in batches of 16)
// produced for this exact fixture, regenerated from origin/main dbd2c372 once the fixture stopped depending on the machine (home and temp directory). The plan id, plan fingerprint and exportedAt
// are the only run-specific values and are normalised before hashing. A change
// to where selection runs must leave every one of these unchanged.
//
// Regenerated for Spec 077 T015 (the plan asks `deliver()`): the fixture rows now
// carry the `_ingest` stamp `deliver` reads a target from, so every non-empty
// artifact has that key in `data`, and the two closed cases omit the 50
// out-of-scope shell rows instead of masking them (270 -> 220 rows). The three
// empty cases did not change.
// 2026-12-25, Spec 077 FR-115: the four whole-project goldens carry one more
// row, the project's scope version (`addScopeVersion`, a fixed row).
const GOLDEN: Record<string, string> = {
  'json-full': '51f418aaf6ca0cec509878d634750dfb8404f72a95af3221ccc539acd3fb6df7',
  'ndjson-full': '110560ef181297dd2f6e701e42e19bcf073a20141191d75832e85c77c5f6d6a0',
  'json-sparse': '5a5fa185b176b057bfc0322023dfc9a53b6fca5da67ac29af42600825c327ea0',
  'ndjson-sparse': '0414fded5595b761e4eb11dcd2eeb92b3f6a1b7c46075448a61c377a76ae60c4',
  'timeline-sparse': '8fa4ad2fea20184796a641daa1c6a07e0e289dbdc29e8ca89e79e4eb7c5f6c0f',
  'json-empty': 'e48c9532d59b279e268a305bde24bde9a11160bf9982185d824e26a766251924',
  'ndjson-empty': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  'timeline-empty': 'd3ce842f5cf41a15bd08cdad20095bb96f7dd24358114f0ed0df7d28abe31562',
  'json-masked': 'd6273f89962d0e5275da36a00dc47da4ef522487d10401bc49ac09dd47d5429d',
  'ndjson-masked': '450e331e4ac11b2df2340a49a95060096b84691db25becaa3f89427e13c92ed0'
}

// `deliver` reads a row's target from the stamp ingest leaves on it; a row
// without one is asked about and never leaves.
const addExportEvent: typeof addRawEvent = (table, id, timestamp, options = {}) => addRawEvent(table, id, timestamp, {
  ...options, data: { _ingest: { target_via: 'explicit' }, ...(options.data ?? {}) }
})

let dir: string
let handlers: Map<string, (_event: unknown, input?: any) => any>
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-export-equivalence-'))
  initDB(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - in.test', '  excludeTargets: []', '  personalDomains: []'].join('\n'))
  const project = { id: 'eng-1', name: 'equivalence', path: dir, createdAt: 1, lastOpened: 1 }
  handlers = new Map()
  registerDataExportIpc({ handle: (name: string, fn: any) => handlers.set(name, fn) } as never,
    { getActiveProject: () => project, getMainWindow: () => null, getCurrentEngagementId: () => project.id } as IpcContext)
  getDB().transaction(() => {
    // The version the open wrote (Spec 077 FR-115): one more system row in a
    // whole-project export, before every other row.
    addScopeVersion(dir)
    for (let n = 0; n < 150; n++) {
      addExportEvent('events', `shell-${String(n).padStart(3, '0')}`, 1000 + n, {
        targetId: n % 3 === 0 ? 'out.test' : 'in.test',
        data: { command: `run-${n} ${os.homedir()}/notes`, stdout: `line ${n}\n`.repeat(1 + n % 7), café: 'ünï' }
      })
    }
    for (let n = 0; n < 60; n++) {
      addExportEvent('events_logged', `req-${n}`, 1000 + n * 2 + 1, { agentType: 'scanner', subtype: 'http_request_start', targetId: 'in.test', data: { flow_id: `f-${n}`, method: 'GET', url: `http://in.test/${n}` } })
      addExportEvent('events_logged', `res-${n}`, 1000 + n * 2 + 2, { agentType: 'scanner', subtype: 'http_response', targetId: 'in.test', data: { flow_id: `f-${n}`, status: 200, response_body: { data: `body-${n}`, encoding: 'text' } } })
    }
  })()
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

// Spec 077 T014: every file now ends with the delivery summary (FR-045). The
// goldens below are the bytes before it, which must not have moved, so the
// summary is cut off here and checked on its own.
function withoutSummary(text: string): { text: string; delivery: Record<string, any> } {
  if (text.startsWith('{\n')) {
    const at = text.lastIndexOf(',\n  "delivery": ')
    expect(at, 'the file carries a top-level delivery').toBeGreaterThan(0)
    return { text: text.slice(0, at) + '\n}', delivery: JSON.parse(text).delivery }
  }
  const lines = text.split('\n')
  const last = JSON.parse(lines[lines.length - 2])
  expect(Object.keys(last), 'the last line is the delivery summary').toEqual(['_delivery'])
  return { text: lines.slice(0, -2).map(line => line + '\n').join(''), delivery: last._delivery }
}
async function exportBytes(request: Record<string, unknown>): Promise<{ text: string; included: number; delivery: Record<string, any> }> {
  const resolved = await handlers.get('data:resolveExportPlan')!({}, request)
  expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
  const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
  expect(executed.ok, JSON.stringify(executed)).toBe(true)
  const stripped = withoutSummary(fs.readFileSync(executed.artifactPath, 'utf8'))
  const text = stripped.text
    .split(resolved.plan.id).join('PLAN').split(resolved.plan.fingerprint).join('FINGERPRINT')
    .replace(/"exportedAt": "[^"]*"/, '"exportedAt": "T"')
  return { text, included: resolved.plan.counts.included, delivery: stripped.delivery }
}
// The fixture embeds this machine's home directory and temp directory, so the
// golden hashes are taken over text with both replaced (raw and JSON-escaped).
const machineFree = (text: string): string => [[os.homedir(), 'HOME'], [dir, 'DIR']].reduce((out, [value, label]) =>
  out.split(value).join(label).split(value.replace(/\\/g, '\\\\')).join(label), text)
const sha = (text: string) => createHash('sha256').update(machineFree(text)).digest('hex')
const sparse = { kind: 'time-range', since: 1130, before: 1140 }
const empty = { kind: 'time-range', since: 5, before: 6 }
const cases: Array<[string, Record<string, unknown>, number]> = [
  ['json-full', { format: 'json', includeOutOfScope: true }, 271],
  ['ndjson-full', { format: 'ndjson', includeOutOfScope: true }, 271],
  ['json-sparse', { format: 'json', includeOutOfScope: true, subset: sparse }, 11],
  ['ndjson-sparse', { format: 'ndjson', includeOutOfScope: true, subset: sparse }, 11],
  ['timeline-sparse', { format: 'timeline', includeOutOfScope: true, subset: sparse }, 11],
  ['json-empty', { format: 'json', includeOutOfScope: true, subset: empty }, 0],
  ['ndjson-empty', { format: 'ndjson', includeOutOfScope: true, subset: empty }, 0],
  ['timeline-empty', { format: 'timeline', includeOutOfScope: true, subset: empty }, 0],
  ['json-masked', { format: 'json', includeOutOfScope: false }, 221],
  ['ndjson-masked', { format: 'ndjson', includeOutOfScope: false }, 221]
]
it.each(cases)('%s writes the same bytes as the main-thread path did', async (name, request, included) => {
  const { text, included: count, delivery } = await exportBytes(request)
  expect(count).toBe(included)
  expect(delivery.delivered).toBe(included)
  if (process.env.REDLOG_PRINT_GOLDEN) console.log(`GOLDEN ${name} ${sha(text)} ${text.length}`)
  else expect(sha(text)).toBe(GOLDEN[name])
})
it('withholding out-of-scope rows changes the output, so the closed case is not the open one by accident', async () => {
  const plain = await exportBytes({ format: 'ndjson', includeOutOfScope: true })
  const closed = await exportBytes({ format: 'ndjson', includeOutOfScope: false })
  expect(closed.text).not.toBe(plain.text)
})
it.each(['json', 'ndjson', 'timeline'])('%s with scrubPii changes only the expected event text and redaction count', async format => {
  const subset = { kind: 'time-range', since: 1000, before: 1300 }
  const plain = await exportBytes({ format, includeOutOfScope: true, scrubPii: false, subset })
  const scrubbed = await exportBytes({ format, includeOutOfScope: true, scrubPii: true, subset })
  expect(plain.text).toContain(os.homedir().replace(/\\/g, '\\\\'))
  expect(scrubbed.text).toBe(scrubOperatorPii(plain.text).replaceAll('<home>', '[REDACTED:pii]'))
  expect(plain.delivery.redacted).toBe(0)
  expect(scrubbed.delivery.redacted).toBe(150)
})
