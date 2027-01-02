import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { initDB, closeDB, getDB, bindDBEngagement } from '../src/core/db/index'
import { runExportTask } from '../src/main/services/export-runner'
import type { ExportTask } from '../src/core/export-task'
import type { ProjectMeta } from '../src/core/project-manager'
import type { ExportPlan } from '../src/core/export-plan'
import { storeBody } from '../src/core/http-body-store'
import { buildExportPlan } from '../src/core/export-planning'

let dir: string, project: ProjectMeta
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-real-worker-'))
  initDB(dir); bindDBEngagement('p')
  project = { id: 'p', name: 'worker', path: dir, createdAt: 1, lastOpened: 1 }
  // The planned path asks `deliver()`: the row carries the stamp it reads a
  // target from, and the project's scope covers that target.
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: p', 'scope:', '  targets:', '    - example.test'].join('\n'))
  getDB().prepare(`INSERT INTO events_logged (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,target_id,data,created_at)
    VALUES ('request',1,'p','s','op','scanner','http_request_start','host','example.test',?,1)`).run(JSON.stringify({ subtype: 'http_request_start', _ingest: { target_via: 'explicit' }, flow_id: 'flow', url: 'http://example.test/', method: 'GET' }))
  fs.rmSync(path.join(dir, 'screenshots'), { recursive: true, force: true })
  getDB().pragma('wal_checkpoint(TRUNCATE)')
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })
const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function har(): ExportTask {
  // The HAR carries the plan's delivery summary, so the task has the approved plan.
  const plan = buildExportPlan(project, { format: 'har' })
  return { kind: 'har', project, approvedPlan: plan, outDir: path.join(dir, 'exports'), options: { snapshot: plan.snapshot, includeEventIds: new Set(plan.selectedEventIds) } }
}
it('runs the production worker read-only, publishes complete HAR and removes its private staging directory', async () => {
  const before = digest(path.join(dir, 'timeline.db'))
  const result = await runExportTask(har())
  if (!('artifactPath' in result)) throw new Error('artifact missing')
  expect(JSON.parse(fs.readFileSync(result.artifactPath, 'utf8')).log.entries[0].request.url).toBe('http://example.test/')
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([path.basename(result.artifactPath)])
  expect(digest(path.join(dir, 'timeline.db'))).toBe(before)
  expect(fs.existsSync(path.join(dir, 'screenshots'))).toBe(false)
})
it('cancels a running production worker after project switch without a late delivery', async () => {
  let allowed = true, ticks = 0
  const running = runExportTask(har(), () => allowed)
  const pulse = setInterval(() => { ticks++; allowed = false }, 1)
  try { await expect(running).rejects.toThrow('project-changed') }
  finally { clearInterval(pulse) }
  expect(ticks).toBeGreaterThan(0)
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})
it('refuses completed output when policy changes before publication', async () => {
  await expect(runExportTask(har(), completed => {
    if (completed) throw new Error('policy-changed')
    return true
  })).rejects.toThrow('policy-changed')
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})
it('does not remove a replacement directory it no longer owns', async () => {
  let replaced = false, retained = ''
  await expect(runExportTask(har(), completed => {
    if (completed && !replaced) {
      retained = fs.readdirSync(path.join(dir, 'exports')).find(name => name.startsWith('.redlog-export-'))!
      const stage = path.join(dir, 'exports', retained)
      fs.renameSync(stage, stage + '-original')
      fs.mkdirSync(stage)
      fs.writeFileSync(path.join(stage, 'unrelated'), 'keep')
      replaced = true
    }
    return true
  })).rejects.toThrow('staging directory changed')
  expect(fs.readFileSync(path.join(dir, 'exports', retained, 'unrelated'), 'utf8')).toBe('keep')
})

// JSON / NDJSON / Timeline delivery: selection, redaction and the digest check run in the worker.
function events(overrides: Record<string, unknown> = {}): ExportTask {
  const plan = buildExportPlan(project, { format: 'json' })
  return { kind: 'events', project, plan: { ...plan, ...overrides } as ExportPlan, format: 'ndjson', metadata: null, outDir: path.join(dir, 'exports') }
}
it('delivers an event file from the worker under the timestamped name and leaves no staging behind', async () => {
  const result = await runExportTask(events())
  if (!('artifactPath' in result)) throw new Error('artifact missing')
  expect(path.basename(result.artifactPath)).toMatch(/^redlog-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(-\d+)?\.ndjson$/)
  const lines = fs.readFileSync(result.artifactPath, 'utf8').trim().split('\n')
  expect(JSON.parse(lines[0]).id).toBe('request')
  expect(JSON.parse(lines.at(-1)!)._delivery.delivered).toBe(1)
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([path.basename(result.artifactPath)])
  const again = await runExportTask(events())
  if (!('artifactPath' in again)) throw new Error('artifact missing')
  expect(again.artifactPath).not.toBe(result.artifactPath)
  expect(fs.readFileSync(result.artifactPath, 'utf8')).toBe(fs.readFileSync(again.artifactPath, 'utf8'))
})
it('refuses an event file whose rows no longer match the approved digest, and publishes nothing', async () => {
  await expect(runExportTask(events({ selectedEvidenceDigest: 'not-the-approved-digest' }))).rejects.toThrow('source-unavailable')
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})
it('refuses an event file when the approved row count no longer matches', async () => {
  await expect(runExportTask(events({ selectedEventIds: ['request', 'gone'] }))).rejects.toThrow('source-unavailable')
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})
// The planned bundle path (Export menu → data:executeExportPlan). The worker's
// database is read-only and its snapshot is fixed, so the seal — the chained row
// a bundle export writes — is inserted here, on main, at the worker's request,
// and comes back as the bundle's last line.
it('seals a planned bundle built in the production worker, through main, and the recipient verifier accepts it', async () => {
  const before = (getDB().prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n
  const plan = buildExportPlan(project, { format: 'bundle' })
  // Recorded after the snapshot: outside the bundle, though before the seal.
  const { insertEvent } = await import('../src/core/db/events')
  const late = insertEvent('shell', { subtype: 'command_start', command: 'after the snapshot' }, { operatorId: 'op' })!
  const result = await runExportTask({ kind: 'bundle', project, approvedPlan: plan, engagementId: 'p', options: {
    snapshot: plan.snapshot, includeEventIds: new Set(plan.selectedEventIds), attachments: plan.attachments,
    exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
    delivery: { summary: plan.delivery, chainHead: plan.chainHead },
    outRoot: path.join(dir, 'exports')
  }, attachmentDigest: plan.attachmentDigest })
  if (!('artifactPath' in result)) throw new Error('artifact missing')
  const lines = fs.readFileSync(path.join(result.artifactPath, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const seal = lines.at(-1)
  expect(JSON.parse(seal.data).subtype).toBe('export_sealed')
  // The planned bundle's seal carries the delivery record (ruling 26): the plan's
  // own digests, the bundle's own export id, and no digest of a file outside it.
  const sealed = JSON.parse(seal.data)
  expect(sealed.delivery).toMatchObject({ v: 1, exportId: sealed.exportId, format: 'bundle', destination: 'folder',
    result: { selectedIdsSha256: plan.delivery.selectedIdsSha256, stubIdsSha256: plan.delivery.stubIdsSha256 } })
  expect(sealed.delivery.result).not.toHaveProperty('artifactSha256')
  expect(lines.map((r) => r.id)).not.toContain(late.id)
  // Main wrote exactly the seal (and the late row); the worker wrote nothing.
  expect((getDB().prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n).toBe(before + 2)
  expect((getDB().prepare('SELECT id FROM events ORDER BY rowid DESC LIMIT 1').get() as { id: string }).id).toBe(seal.id)
  const { verifyBundleDir } = await import('../src/core/bundle-verify')
  expect(verifyBundleDir(result.artifactPath).seal).toBe('sealed')
  const python = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0)
  if (python) {
    const r = spawnSync(python, ['-I', path.resolve('tools/redlog-verify.py'), '--hash-only', result.artifactPath], { encoding: 'utf8' })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toMatch(/Seal\s+: CONSISTENT, SIGNATURE NOT VERIFIED .*after rows recorded past the export boundary/)
  }
})
// C3.2: the same bundle in one file. Extracted with the one command the user
// guide gives, it verifies as the folder does.
it('hands a planned bundle over as one .redlog file that extracts to a bundle the recipient verifier accepts', async () => {
  const plan = buildExportPlan(project, { format: 'bundle' })
  const result = await runExportTask({ kind: 'bundle', project, approvedPlan: plan, engagementId: 'p', singleFile: true, options: {
    snapshot: plan.snapshot, includeEventIds: new Set(plan.selectedEventIds), attachments: plan.attachments,
    exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
    delivery: { summary: plan.delivery, chainHead: plan.chainHead },
    outRoot: path.join(dir, 'exports')
  }, attachmentDigest: plan.attachmentDigest })
  if (!('artifactPath' in result)) throw new Error('artifact missing')
  // The one file is all that is left: no folder, no staging.
  expect(path.basename(result.artifactPath)).toMatch(/^bundle-.*\.redlog$/)
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([path.basename(result.artifactPath)])
  const { stageRedlogFile } = await import('../src/core/bundle-import/archive')
  const { IMPORT_LIMITS } = await import('../src/core/bundle-import/limits')
  const { verifyBundleDir } = await import('../src/core/bundle-verify')
  const extracted = path.join(dir, 'extracted')
  await stageRedlogFile(result.artifactPath, extracted, IMPORT_LIMITS, null)
  expect(verifyBundleDir(extracted).seal).toBe('sealed')
  const python = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0)
  if (python) {
    const byPython = path.join(dir, 'by-python')
    const unpacked = spawnSync(python, ['-m', 'zipfile', '-e', result.artifactPath, byPython], { encoding: 'utf8' })
    expect(unpacked.status, unpacked.stdout + unpacked.stderr).toBe(0)
    const names = (root: string) => (fs.readdirSync(root, { recursive: true }) as string[]).sort()
    expect(names(byPython)).toEqual(names(extracted))
    for (const name of names(extracted)) if (fs.statSync(path.join(extracted, name)).isFile()) expect(digest(path.join(byPython, name)), name).toBe(digest(path.join(extracted, name)))
    const r = spawnSync(python, ['-I', path.resolve('tools/redlog-verify.py'), '--hash-only', byPython], { encoding: 'utf8' })
    expect(r.status, r.stdout + r.stderr).toBe(0)
  }
})
it('cancels a running event file after project switch and refuses it on a completion policy change', async () => {
  let allowed = true
  const running = runExportTask(events(), () => allowed)
  const pulse = setInterval(() => { allowed = false }, 1)
  try { await expect(running).rejects.toThrow('project-changed') } finally { clearInterval(pulse) }
  await expect(runExportTask(events(), completed => { if (completed) throw new Error('policy-changed'); return true })).rejects.toThrow('policy-changed')
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})

// A bundle that wrote other rows than the plan's summary names is refused before
// its seal is written (ruling 26): the record never says more than what left.
it('refuses a planned bundle whose written rows are not the ones the plan\'s summary names, and seals nothing', async () => {
  const before = (getDB().prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n
  const plan = buildExportPlan(project, { format: 'bundle' })
  expect(plan.selectedEventIds).toContain('request')
  await expect(runExportTask({ kind: 'bundle', project, approvedPlan: plan, engagementId: 'p', options: {
    snapshot: plan.snapshot, includeEventIds: new Set(), attachments: plan.attachments,
    exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
    delivery: { summary: plan.delivery, chainHead: plan.chainHead },
    outRoot: path.join(dir, 'exports')
  }, attachmentDigest: plan.attachmentDigest })).rejects.toThrow('source-unavailable')
  expect((getDB().prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n).toBe(before)
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})

// The seal of a json / ndjson / timeline / HAR export is written by the caller
// through `beforePublish`, between the completion checks and publication
// (Spec 077 S19 a).
it('hands the staged file\'s digest to beforePublish once, before it is published, and publishes the same bytes', async () => {
  const seen: Array<{ sha256: string; published: string[] }> = []
  const result = await runExportTask(events(), undefined, ({ sha256 }) => {
    seen.push({ sha256, published: fs.readdirSync(path.join(dir, 'exports')).filter((name) => !name.startsWith('.redlog-export-')) })
  })
  if (!('artifactPath' in result)) throw new Error('artifact missing')
  expect(seen).toHaveLength(1)
  expect(seen[0].published).toEqual([])
  expect(seen[0].sha256).toBe(digest(result.artifactPath))
})
it('publishes nothing when beforePublish throws', async () => {
  await expect(runExportTask(events(), undefined, () => { throw new Error('seal-failed') })).rejects.toThrow('seal-failed')
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})
it('does not call beforePublish for a completion it refuses', async () => {
  let calls = 0
  await expect(runExportTask(events(), (completed) => { if (completed) throw new Error('policy-changed'); return true }, () => { calls++ })).rejects.toThrow('policy-changed')
  await expect(runExportTask(har(), (completed) => !completed, () => { calls++ })).rejects.toThrow('project-changed')
  expect(calls).toBe(0)
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})
it('fails when publication fails after the seal, and does not take the seal back', async () => {
  let sealed = 0
  await expect(runExportTask(events(), undefined, () => {
    sealed++
    // The staged file goes missing between the seal and the link.
    const stage = fs.readdirSync(path.join(dir, 'exports')).find((name) => name.startsWith('.redlog-export-'))!
    fs.rmSync(path.join(dir, 'exports', stage, 'events.part'))
  })).rejects.toThrow()
  expect(sealed).toBe(1)
  expect(fs.readdirSync(path.join(dir, 'exports'))).toEqual([])
})
it('hands a HAR\'s digest to beforePublish too', async () => {
  let sha = ''
  const result = await runExportTask(har(), undefined, (artifact) => { sha = artifact.sha256 })
  if (!('artifactPath' in result)) throw new Error('artifact missing')
  expect(sha).toBe(digest(result.artifactPath))
})

it.each(['json', 'ndjson', 'timeline'] as const)(
  '%s masks values from unselected loot rows, nested data and saved text in the worker',
  async (format) => {
    const lootValue = ['canary', 'from', 'outside'].join('-')
    const pluginValue = ['canary', 'plugin', 'literal'].join('-')
    const manualValue = ['canary', 'manual', 'decision'].join('-')
    const saved = storeBody({ data: 'prefix ' + lootValue, encoding: 'text', size: 0, sha256: '' })!
    const add = (id: string, ts: number, agent: string, subtype: string, data: Record<string, unknown>) => {
      getDB().prepare(`INSERT INTO events_logged
        (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,target_id,data,created_at)
        VALUES (?,?,'p','s','op',?,?,'host','example.test',?,?)`)
        .run(id, ts, agent, subtype, JSON.stringify({ subtype, _ingest: { target_via: 'explicit' }, ...data }), ts)
    }
    add('source', 10, 'shell', 'command_end', { command: 'observe', stdout: 'api_key=' + lootValue })
    add('loot', 11, 'loot', 'loot_detected', { _causes: ['source'] })
    add('selected', 20, 'shell', 'command_end', {
      command: 'share ' + manualValue, stdout_ref: saved, nested: { value: lootValue, plugin: pluginValue }
    })
    getDB().prepare(`INSERT INTO delivery_replacements (event_id, field, value, value_sha256, created_at, audit_event_id)
      VALUES ('selected','command',?,'manual',20,'record')`).run('share [redacted]')
    const pluginLiterals = [pluginValue]
    const planned = await runExportTask({ kind: 'plan', project, pluginLiterals, request: {
      format, subset: { kind: 'time-range', since: 20, before: 21 }
    } })
    if (!('plan' in planned)) throw new Error('plan missing')
    expect(planned.plan.selectedEventIds).toEqual(['selected'])
    expect(planned.plan.counts.redacted).toBe(1)

    const written = await runExportTask({
      kind: 'events', project, plan: planned.plan, format, pluginLiterals, metadata: null, outDir: path.join(dir, 'exports')
    })
    if (!('artifactPath' in written)) throw new Error('artifact missing')
    const text = fs.readFileSync(written.artifactPath, 'utf8')
    expect(text).not.toContain(lootValue)
    expect(text).not.toContain(pluginValue)
    expect(text).not.toContain(manualValue)
    expect(text).not.toContain(saved.sha256)
    const [row, summary] = format === 'ndjson'
      ? text.trim().split('\n').map(line => JSON.parse(line)).map((line, index) => index ? line._delivery : line)
      : [JSON.parse(text).events[0], JSON.parse(text).delivery]
    expect(row.data).toMatchObject({
      command: 'share [redacted]', stdout: 'prefix [REDACTED:loot]',
      nested: { value: '[REDACTED:loot]', plugin: '[REDACTED:denylist]' }
    })
    expect(summary.redacted).toBe(planned.plan.counts.redacted)
  }
)
