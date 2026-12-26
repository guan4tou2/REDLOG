// The golden masking corpus through every export that writes a file: JSON,
// NDJSON, Timeline, Markdown and HAR, each through the Export dialog's own two
// IPC calls (data:resolveExportPlan, then data:executeExportPlan) and the
// export worker production runs. masking-corpus-surfaces.test.ts holds the
// bundle, the plan preview and the API reads; this file holds the rest.
//
// No secret of the corpus may be in a written file or the manifest beside it,
// raw or JSON-escaped once or twice. The command-line cases are also a row's
// `command`, where a real command line is stored, and the corpus is also in an
// AI session, which is what the Markdown export writes. Every value is synthetic,
// built from fragments at run time.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ARGV_CASES, MASK_WORDS, MUST_MASK, MUST_STAY, nm, secretForms } from './helpers/masking-corpus'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-mask-files-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
process.env.REDLOG_KEYS_DIR = path.join(FAKE_HOME, 'keys')

const { initDB, closeDB, bindDBEngagement } = await import('../../src/core/db/index')
const ops = await import('../../src/core/db/operators')
const events = await import('../../src/core/db/events')
const { registerDataExportIpc } = await import('../../src/main/ipc/data-export')
const { queryActivityPage } = await import('../../src/core/db/activity-queries')
const { parseQuery } = await import('../../src/core/query/contract')
const { closeHttpBodyIndex } = await import('../../src/core/http-body-index')

const ENG = 'eng-mask-files'
const TARGET = 'app.example.test'
const AUTH = nm('Author', 'ization')
const HTTP_BEARER = nm('sv-file-bear', 'er-0123456789abcdef')
const HTTP_COOKIE = nm('sv-file-', 'cookie-0123456789')
const HTTP_QUERY = nm('sv-file-', 'query-0123456789')
const HTTP_FORM = nm('sv-file-', 'form-0123456789')
const HTTP_SECRETS = [HTTP_BEARER, HTTP_COOKIE, HTTP_QUERY, HTTP_FORM]

const FORMATS = ['json', 'ndjson', 'timeline', 'markdown', 'har'] as const
type Format = typeof FORMATS[number]

let root = ''
let dir = ''
const written: Partial<Record<Format, string>> = {}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-mask-files-'))
  dir = path.join(root, 'project')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), [
    'engagement:', `  id: ${ENG}`, 'scope:', '  targets:', `    - ${TARGET}`,
    'redaction:', '  denylist:', ...MASK_WORDS.map((w) => `    - ${JSON.stringify(w)}`)
  ].join('\n'))
  initDB(dir); bindDBEngagement(ENG)
  ops.createOperator({ id: 'op-mask', name: 'op-mask', token: ops.generateToken(), isPrimary: true })
  const ins = (type: string, data: Record<string, unknown>) =>
    events.insertEvent(type, { _ingest: { target_via: 'explicit' }, ...data }, { operatorId: 'op-mask', targetId: TARGET })!
  // The Markdown export is one AI session's transcript, so the corpus is in
  // one as well: a prompt per case, and each command line as a Bash call with
  // its result.
  const agent = (data: Record<string, unknown>) => ins('agent', { agent: 'claude-code', session_id: 'sess-mask', ...data })
  const anchor = agent({ subtype: 'user_message', full: 'corpus-session' })
  for (const c of MUST_MASK) agent({ subtype: 'user_message', full: `corpus-${c.id}\n${c.input}` })
  ARGV_CASES.forEach((c, i) => {
    agent({ subtype: 'tool_call', tool_name: 'Bash', tool_use_id: `toolu_${i}`, tool_input: { command: c.input } })
    agent({ subtype: 'tool_result', tool_use_id: `toolu_${i}`, output: `argv-${c.id}\n${c.input}` })
  })
  for (const c of [...MUST_MASK, ...MUST_STAY]) {
    ins('shell', { subtype: 'command_end', command: `corpus-${c.id}`, exit_code: 0, stdout: c.input, terminalId: 't-mask', pid: 7101 })
  }
  for (const c of ARGV_CASES) {
    ins('shell', { subtype: 'command_end', command: c.input, exit_code: 0, stdout: `argv-${c.id}`, terminalId: 't-mask', pid: 7101 })
  }
  ins('scanner', {
    subtype: 'http_request_start', flow_id: 'f-files', method: 'POST', url: `https://${TARGET}/login?${nm('api', '_key')}=${HTTP_QUERY}`, host: TARGET, path: '/login', port: 443, scheme: 'https',
    request_headers: [['Host', TARGET], [AUTH, `Bearer ${HTTP_BEARER}`], ['Cookie', `sid=${HTTP_COOKIE}`], ['Content-Type', 'application/x-www-form-urlencoded']],
    request_body: `user=svc-demo&${nm('pass', 'word')}=${HTTP_FORM}`
  })
  ins('scanner', { subtype: 'http_response', flow_id: 'f-files', method: 'POST', url: `https://${TARGET}/login`, status: 200, response_headers: [['Content-Type', 'text/plain']] })

  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  registerDataExportIpc({ handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } as never,
    { getActiveProject: () => ({ id: ENG, name: 'mask', path: dir, createdAt: 1, lastOpened: 1 }) } as never)
  const parsed = parseQuery(''); if (!parsed.ok) throw new Error('query')
  const snapshot = queryActivityPage({ projectId: ENG, parsed: parsed.parsed }).snapshot
  for (const format of FORMATS) {
    const request = format === 'markdown'
      ? { format, subset: { kind: 'session', projectId: ENG, anchorEventId: anchor.id, snapshot }, transcriptMode: 'full' }
      : { format }
    const plan = await handlers.get('data:resolveExportPlan')!({}, request) as { ok: boolean; plan: { id: string } }
    if (!plan.ok) throw new Error(`${format}: ${JSON.stringify(plan)}`)
    const done = await handlers.get('data:executeExportPlan')!({}, { planId: plan.plan.id }) as { ok: boolean; artifactPath: string }
    if (!done.ok) throw new Error(`${format}: ${JSON.stringify(done)}`)
    const manifest = `${done.artifactPath}.manifest.json`
    written[format] = [done.artifactPath, manifest].map((f) => fs.readFileSync(f, 'utf8')).join('\n')
  }
}, 120_000)

afterAll(() => {
  closeHttpBodyIndex()
  closeDB()
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
})

describe('the golden masking corpus in every exported file', () => {
  for (const format of FORMATS) {
    it(`${format}: the file was written and carries what was masked (positive controls)`, () => {
      const text = written[format]!
      expect(text).toContain('[REDACTED:')
      if (format === 'har') {
        expect(text).toContain(`https://${TARGET}/login`)
      } else {
        for (const c of MUST_MASK) expect(text, `${format} carries ${c.id}`).toContain(`corpus-${c.id}`)
        for (const c of ARGV_CASES) expect(text, `${format} carries the command of ${c.id}`).toContain(`argv-${c.id}`)
      }
    })

    it(`${format}: no secret of the corpus survives, raw or JSON-escaped`, () => {
      const text = written[format]!
      for (const c of MUST_MASK) for (const s of c.secrets) for (const form of secretForms(s)) {
        expect(text.includes(form), `${format} carries a secret of ${c.id}`).toBe(false)
      }
      for (const s of HTTP_SECRETS) for (const form of secretForms(s)) expect(text.includes(form), `${format} carries an HTTP secret`).toBe(false)
    })
  }

  for (const format of ['json', 'ndjson'] as const) {
    it(`${format}: every negative case arrives as recorded (no over-masking)`, () => {
      const text = written[format]!
      for (const c of MUST_STAY) expect(secretForms(c.input).some((form) => text.includes(form)), `${format} changed ${c.id}`).toBe(true)
    })
  }
})
