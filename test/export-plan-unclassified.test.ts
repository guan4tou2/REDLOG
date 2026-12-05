import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDB, getDB, initDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { buildExportPlan } from '../src/core/export-planning'
import type { ExportRequest } from '../src/core/export-plan'
import { addExportEvent } from './helpers/export-fixtures'

// A row with no detected target, or a target the scope does not list, is
// `unanswered` under `deliver()`: it is withheld, not masked, and the plan counts
// it as such. (It used to be masked with its output replaced and counted as
// `maskedUnclassified`.)
let dir: string

function project(scope: { targets: string[]; excludeTargets?: string[] }): void {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-plan-unclassified-'))
  initDB(dir)
  const lines = ['engagement:', '  id: eng-1', 'scope:', '  targets:', ...scope.targets.map(t => `    - ${t}`)]
  if (scope.targets.length === 0) lines[lines.length - 1] = '  targets: []'
  if (scope.excludeTargets?.length) lines.push('  excludeTargets:', ...scope.excludeTargets.map(t => `    - ${t}`))
  fs.writeFileSync(path.join(dir, 'config.yaml'), lines.join('\n'))
  getDB().transaction(() => {
    // (a) a command that names no target, with output
    addExportEvent('events', 'a-targetless', 1000, { targetId: null, data: { _ingest: { target_via: 'none' }, command: 'cat /etc/passwd | grep root', stdout: 'root:x:0:0\n' } })
    // (b) a row with no target and nothing a scope mask would touch
    addExportEvent('events', 'b-bare', 1001, { targetId: null, agentType: 'system', subtype: 'recording_paused', data: { _ingest: { target_via: 'none' } } })
    // (c) an in-scope command
    addExportEvent('events', 'c-in', 1002, { targetId: 'app.acme.test', data: { _ingest: { target_via: 'explicit' }, command: 'curl app.acme.test', stdout: 'ok' } })
    // (d) an out-of-scope command
    addExportEvent('events', 'd-out', 1003, { targetId: 'other.test', data: { _ingest: { target_via: 'explicit' }, command: 'curl other.test', stdout: 'secret' } })
  })()
}

const plan = (request: ExportRequest) =>
  buildExportPlan({ id: 'eng-1', name: 'p', path: dir, createdAt: 1, lastOpened: 1 } as never, request)

afterEach(() => { closeDB(); closeHttpBodyIndex(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('the plan counts what the scope leaves unanswered or out', () => {
  describe('with scope targets', () => {
    beforeEach(() => project({ targets: ['app.acme.test', '10.20.0.0/24'] }))

    it('withholds the targetless command as unanswered and the out-of-scope one as out of scope; a system row always leaves', () => {
      const { counts } = plan({ format: 'json' })
      // a: no target (unanswered); b: a system row (delivered); c: in scope; d: out of scope
      expect(counts).toMatchObject({ examined: 4, included: 2, inScope: 2, unanswered: 1, outOfScope: 1, includedOutOfScope: 0 })
    })

    it('delivers the out-of-scope command, and still not the targetless one, when the export includes out-of-scope rows', () => {
      const { counts } = plan({ format: 'json', includeOutOfScope: true })
      expect(counts).toMatchObject({ included: 3, inScope: 2, unanswered: 1, outOfScope: 1, includedOutOfScope: 1 })
    })

    it('a bundle counts the same', () => {
      expect(plan({ format: 'bundle' }).counts).toMatchObject({ included: 2, unanswered: 1, outOfScope: 1 })
    })

    it('HAR carries no commands: nothing of the kind is selected', () => {
      expect(plan({ format: 'har' }).counts).toMatchObject({ included: 0, examined: 0 })
    })
  })

  it('with a scope that has no targets, every targeted row is unanswered and the excluded one is out of scope', () => {
    project({ targets: [], excludeTargets: ['other.test'] })
    const { counts } = plan({ format: 'json' })
    expect(counts).toMatchObject({ examined: 4, included: 1, unanswered: 2, outOfScope: 1 })
  })

  it('with no scope at all, every non-system row is unanswered', () => {
    project({ targets: [] })
    expect(plan({ format: 'json' }).counts).toMatchObject({ included: 1, unanswered: 3, outOfScope: 0 })
  })
})
