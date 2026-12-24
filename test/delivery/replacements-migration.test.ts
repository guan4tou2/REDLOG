// Spec 077 T055 (Q32): the replacements an operator made with `sanitize` are
// copied into the table delivery reads, and nothing they hid becomes visible
// in any export.
//
// The current schema no longer creates sanitized_events; a project an earlier
// version made still has it, and nothing writes it any more.
//
// Two databases as an earlier version left them:
//   - the committed golden-pre071 project, written by code before Spec 071;
//   - a project made here, sanitized, and then put back in the earlier shape
//     (no delivery_replacements table), whose secret matches no rule of the
//     current policy: the case Q32 is about. The value is high-entropy text
//     the write path flagged, and the delivery policy has no entropy rule (S48).
//
// Values are assembled at run time; nothing here is a real credential.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { requires } from '../helpers/requires'
import { directScope } from '../helpers/delivered-fixtures'

// data-export.ts imports `dialog` and `shell`; nothing here opens either.
vi.mock('electron', () => ({ shell: { showItemInFolder: vi.fn() }, dialog: {} }))

const sqlite = requires('better-sqlite3')
const Database = sqlite.ok ? (await import('better-sqlite3')).default : null
const GOLDEN = path.join(__dirname, '..', 'fixtures', 'golden-pre071', 'project')
const HOST = 'migrate.test'
const SECRET = ['Qx7v', 'Lm2R', 'k9Zp', '4Tn8', 'Wc3Y'].join('')
const MESSAGE_SECRET = ['Hb5s', 'Ue1K', 'oP6d', 'Jr0F', 'gV2N'].join('')

const tmps: string[] = []
const tmp = (label: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-repl-${label}-`))
  tmps.push(d)
  return d
}
const tableExists = (db: InstanceType<NonNullable<typeof Database>>, name: string): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
const filesUnder = (dir: string): string[] => fs.statSync(dir).isDirectory()
  ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name))
  : [dir]

sqlite.describe('manual replacements migrate to delivery (Spec 077 T055, Q32)', () => {
  const prevKeys = process.env.REDLOG_KEYS_DIR
  beforeAll(() => { process.env.REDLOG_KEYS_DIR = tmp('keys') })
  afterAll(() => {
    for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
  })

  describe('the committed pre-071 project', () => {
    it('copies each sanitized_events row with its digest and its system.sanitized row, and leaves the old table as it was', async () => {
      const dir = path.join(tmp('golden'), 'project')
      fs.cpSync(GOLDEN, dir, { recursive: true })
      const raw = new Database!(path.join(dir, 'timeline.db'), { readonly: true })
      expect(tableExists(raw, 'delivery_replacements'), 'the fixture predates the table').toBe(false)
      const old = raw.prepare('SELECT * FROM sanitized_events ORDER BY source_event_id, field').all() as Array<Record<string, unknown>>
      raw.close()
      expect(old.length).toBeGreaterThan(0)

      const db = await import('../../src/core/db/index')
      db.initDB(dir)
      try {
        const now = db.getDB().prepare('SELECT * FROM delivery_replacements ORDER BY event_id, field').all()
        expect(now).toEqual(old.map((r) => ({
          event_id: r.source_event_id, field: r.field, value: r.sanitized_value,
          value_sha256: r.replacement_sha256, created_at: r.created_at, audit_event_id: r.sanitized_event_id
        })))
        // The audit row each one points at is on the chain and names it.
        for (const r of old) {
          const audit = db.getDB().prepare('SELECT agent_type, data FROM events WHERE id = ?').get(r.sanitized_event_id) as { agent_type: string; data: string }
          expect(audit.agent_type).toBe('system')
          const data = JSON.parse(audit.data) as { subtype: string; replacements: Array<{ event: string; field: string; sha256: string }> }
          expect(data.subtype).toBe('sanitized')
          expect(data.replacements).toContainEqual({ event: r.source_event_id, field: r.field, sha256: r.replacement_sha256 })
          expect(crypto.createHash('sha256').update(String(r.sanitized_value)).digest('hex')).toBe(r.replacement_sha256)
        }
        expect(db.getDB().prepare('SELECT * FROM sanitized_events ORDER BY source_event_id, field').all()).toEqual(old)
        // A second open copies nothing again.
        expect((await import('../../src/core/db/retired-manual-replacements')).migrateManualReplacements(db.getDB())).toBe(0)
      } finally { db.closeDB() }
    })
  })

  describe('a project sanitized by an earlier version', () => {
    let dir = ''
    const ids: Record<string, string> = {}

    beforeAll(async () => {
      dir = path.join(tmp('old'), 'project')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', `    - ${HOST}`].join('\n'))
      const db = await import('../../src/core/db/index')
      const events = await import('../../src/core/db/events')
      const ops = await import('../../src/core/db/operators')
      const { sanitize } = await import('../helpers/manual-replacements')
      db.initDB(dir)
      db.bindDBEngagement('eng-1')
      ops.createOperator({ id: 'op', name: 'op', token: ops.generateToken(), isPrimary: true })
      const who = { operatorId: 'op', targetId: HOST }
      const out = `token ${SECRET}\n`
      ids.cmd = events.insertEvent('shell', { _ingest: { target_via: 'explicit' }, subtype: 'command_end', command: `curl ${HOST}`, exit_code: 0, stdout: out,
        redactions: [{ field: 'stdout', start: 6, end: 6 + SECRET.length, pattern: 'entropy', hint: '' }] }, who)!.id
      // `sanitize` reads chained rows only.
      const message = `failed: ${MESSAGE_SECRET}`
      ids.http = events.insertEvent('browser', { _ingest: { target_via: 'explicit' }, subtype: 'console_error', level: 'error', url: `https://${HOST}/`, host: HOST,
        tab_id: 't', message, redactions: [{ field: 'message', start: 8, end: 8 + MESSAGE_SECRET.length, pattern: 'entropy', hint: '' }] }, who)!.id
      ids.req = events.insertEvent('scanner', { _ingest: { target_via: 'explicit' }, subtype: 'http_request_start', flow_id: 'f-1', method: 'GET', url: `https://${HOST}/`, host: HOST }, who)!.id
      expect(sanitize({ eventIds: [ids.cmd], fields: ['stdout'], operatorId: 'op', engagementId: 'eng-1', legacyTable: true }).applied).toBe(1)
      expect(sanitize({ eventIds: [ids.http], fields: ['message'], operatorId: 'op', engagementId: 'eng-1', legacyTable: true }).applied).toBe(1)
      db.closeDB()
      // The earlier version's shape: the replacements are only in sanitized_events.
      const raw = new Database!(path.join(dir, 'timeline.db'))
      raw.exec('DROP TABLE delivery_replacements')
      expect(raw.prepare('SELECT COUNT(*) AS n FROM sanitized_events').get()).toEqual({ n: 2 })
      raw.close()
    }, 60_000)

    /** Every format, through the app's IPC path and the export worker
     *  (`out/main/export-worker.js`, which the unit legs build first). */
    async function exportEverything(label: string): Promise<Map<string, string>> {
      const db = await import('../../src/core/db/index')
      const { registerDataExportIpc } = await import('../../src/main/ipc/data-export')
      const { ExportPlanRegistry } = await import('../../src/core/export-plan')
      const { exportBundle } = await import('../../src/core/bundle-export')
      const { closeHttpBodyIndex } = await import('../../src/core/http-body-index')
      db.initDB(dir)
      db.bindDBEngagement('eng-1')
      const bytes = new Map<string, string>()
      try {
        const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
        registerDataExportIpc({ handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, fn) } as never,
          { getActiveProject: () => ({ id: 'eng-1', path: dir }) } as never,
          { planRegistry: new ExportPlanRegistry() })
        for (const format of ['json', 'ndjson', 'timeline', 'har', 'bundle'] as const) {
          const plan = await handlers.get('data:resolveExportPlan')!({}, { format, subset: { kind: 'all' } }) as { ok: boolean; plan?: { id: string }; error?: string }
          if (!plan.ok || !plan.plan) throw new Error(`${label} ${format}: ${plan.error}`)
          const done = await handlers.get('data:executeExportPlan')!({}, { planId: plan.plan.id }) as { ok: boolean; artifactPath?: string; error?: string }
          if (!done.ok || !done.artifactPath) throw new Error(`${label} ${format}: ${done.error}`)
          bytes.set(format, filesUnder(done.artifactPath).map((f) => fs.readFileSync(f, 'latin1')).join('\n'))
        }
        // The direct bundle, and the v4 format as earlier versions wrote it.
        for (const [name, version] of [['direct bundle', undefined], ['v4 bundle', 4]] as const) {
          const out = exportBundle('eng-1', { ...directScope(HOST), outRoot: tmp(`${label}-${version ?? 5}`), ...(version ? { bundleVersion: version } : {}) })
          bytes.set(name, filesUnder(out.outDir).map((f) => fs.readFileSync(f, 'latin1')).join('\n'))
        }
      } finally {
        closeHttpBodyIndex()
        db.closeDB()
      }
      return bytes
    }

    it('opening it copies the replacements, and no export carries what they hid', async () => {
      const bytes = await exportEverything('migrated')
      expect([...bytes.keys()]).toEqual(['json', 'ndjson', 'timeline', 'har', 'bundle', 'direct bundle', 'v4 bundle'])
      for (const [format, text] of bytes) {
        expect(text, `${format} carries the stdout secret`).not.toContain(SECRET)
        expect(text, `${format} carries the console secret`).not.toContain(MESSAGE_SECRET)
      }
      const raw = new Database!(path.join(dir, 'timeline.db'), { readonly: true })
      expect(raw.prepare('SELECT event_id, field FROM delivery_replacements ORDER BY field').all())
        .toEqual([{ event_id: ids.http, field: 'message' }, { event_id: ids.cmd, field: 'stdout' }])
      raw.close()
    }, 120_000)

    it('a replacement an earlier version writes after the copy is picked up on the next open', async () => {
      const raw = new Database!(path.join(dir, 'timeline.db'))
      const value = 'token [redacted]\n'
      raw.prepare('INSERT OR REPLACE INTO sanitized_events VALUES (?, ?, ?, ?, ?, ?)')
        .run(ids.req, 'url', value, crypto.createHash('sha256').update(value).digest('hex'), Date.now() + 60_000, 'audit-from-earlier-version')
      raw.close()
      const db = await import('../../src/core/db/index')
      db.initDB(dir)
      try {
        const { manualReplacementsOf } = await import('../../src/core/delivery/replacements')
        expect(manualReplacementsOf(ids.req)).toEqual({ url: value })
      } finally { db.closeDB() }
    })

    it('positive control: without the copied replacements, the same exports carry both secrets', async () => {
      const raw = new Database!(path.join(dir, 'timeline.db'))
      // An empty sanitized_events too, or the next open copies them back.
      raw.exec('DELETE FROM delivery_replacements; DELETE FROM sanitized_events')
      raw.close()
      const bytes = await exportEverything('control')
      expect(bytes.get('json')).toContain(SECRET)
      expect(bytes.get('json')).toContain(MESSAGE_SECRET)
      expect(bytes.get('bundle')).toContain(SECRET)
    }, 120_000)
  })
})
