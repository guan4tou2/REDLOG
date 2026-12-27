import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { loadConfig } from '../src/core/config'
import { closeDB, getDB, initDB } from '../src/core/db/index'
import { createApiHarExporter, writeApiHar } from '../src/core/har-export-stream'
import { runExportTask } from '../src/main/services/export-runner'
import { addExportEvent, addScopeVersion } from './helpers/export-fixtures'

// #19: GET /api/export/har wrote its HAR on the main thread (8 s at 70k
// exchanges). The app now runs the same function, writeApiHar, in the export
// worker. These hold that the worker's file and the record main seals are the
// in-process ones byte for byte, with the delivery mask applied in both, and
// that a worker that cannot answer fails rather than sending an empty HAR.

const SECRET = `sv-api-har-${process.pid}`
let dir = ''
const project = () => ({ id: 'eng-1', name: 'api-har', path: dir, createdAt: 1, lastOpened: 1 })
const explicit = { target_via: 'explicit' }

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-api-har-worker-'))
  initDB(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - example.test'].join('\n'))
  addScopeVersion(dir)
  getDB().transaction(() => {
    for (let n = 0; n < 60; n++) {
      addExportEvent('events_logged', `req-${n}`, 1000 + 2 * n, { agentType: 'scanner', subtype: 'http_request_start', data: {
        _ingest: explicit, flow_id: `f-${n}`, method: 'GET', url: `http://example.test/${n}?api_key=${SECRET}`, host: 'example.test',
        request_headers: [['Host', 'example.test'], ['Authorization', `Bearer ${SECRET}`]]
      } })
      addExportEvent('events_logged', `res-${n}`, 1001 + 2 * n, { agentType: 'scanner', subtype: 'http_response', data: {
        _ingest: explicit, flow_id: `f-${n}`, status: 200, response_body: { data: `response-${n}`, encoding: 'text' }
      } })
    }
    // Not a scanner row, and out of scope: neither is in the HAR.
    addExportEvent('events_logged', 'other', 5000, { agentType: 'scanner', subtype: 'http_request_start', targetId: 'elsewhere.test',
      data: { _ingest: explicit, flow_id: 'f-other', method: 'GET', url: 'http://elsewhere.test/' } })
  })()
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

it('writes in the worker the HAR and the seal record it writes in process', async () => {
  const query = { limit: 50_000 }
  const config = loadConfig(dir)
  const here = writeApiHar(query, config, path.join(dir, 'here.har'))
  const outDir = fs.mkdtempSync(path.join(dir, 'worker-'))
  const worker = await createApiHarExporter(runExportTask, project, () => [])(query, config, outDir)
  const bytes = fs.readFileSync(worker.file)
  expect(bytes.equals(fs.readFileSync(here.file))).toBe(true)
  expect({ loaded: worker.loaded, summary: worker.summary }).toEqual({ loaded: here.loaded, summary: here.summary })
  const entries = JSON.parse(bytes.toString()).log.entries as Array<{ request: { url: string } }>
  expect(entries).toHaveLength(60)
  expect(bytes.toString()).not.toContain(SECRET)
  expect(worker.summary.redacted).toBeGreaterThan(0)
  expect(path.dirname(worker.file)).toBe(outDir)
})

it('fails, and writes nothing, when the project it was asked for is not the open one', async () => {
  const outDir = fs.mkdtempSync(path.join(dir, 'worker-'))
  await expect(createApiHarExporter(runExportTask, () => null, () => [])({ limit: 10 }, loadConfig(dir), outDir)).rejects.toThrow('no-active-project')
  await expect(createApiHarExporter(runExportTask, () => ({ ...project(), path: path.join(dir, 'gone') }), () => [])({ limit: 10 }, loadConfig(dir), outDir)).rejects.toThrow('project-changed')
  expect(fs.readdirSync(outDir)).toEqual([])
})
