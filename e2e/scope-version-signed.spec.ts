import { type ElectronApplication, type Page } from '@playwright/test'
import { test, expect, resetShared } from './fixtures'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { openTestProject, answerPendingViaBridge } from './helpers'
import { verifyBundleDir } from '../src/core/bundle-verify'

// Spec 077 FR-115: the `observed` scope version a project's first open writes is
// a chained row like any other, so it is signed by the operator's key like any
// other. The key is made when the API registers the primary operator, part of
// opening the project: a version written before that is unsigned, and a bundle
// that holds it fails authentication in both verifiers (#244, install-smoke).
//
// The real app, a new project with a scope, the planned bundle export, and both
// verifiers with authentication on.

test.describe.serial('a new project\'s scope version is signed', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async ({ sharedApp }) => {
    await resetShared(sharedApp)
    const launched = sharedApp
    app = launched.app
    page = launched.page
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'e2e-scope-version-signed', { scope: { targets: ['10.0.0.0/24'] } })
  })

  test.afterAll(async ({ sharedApp }) => {
    await resetShared(sharedApp)
  })

  test('the bundle holds the observed version, signed, and both verifiers authenticate it', async () => {
    test.setTimeout(60_000)
    await answerPendingViaBridge(page, { format: 'bundle', subset: { kind: 'all' } })
    const plan = await page.evaluate(async () => window.redlog.data.resolveExportPlan({ format: 'bundle', subset: { kind: 'all' } })) as { ok: boolean; plan?: { id: string }; error?: string }
    expect(plan.ok, `plan failed: ${plan.error}`).toBe(true)
    const done = await page.evaluate(async (id) => window.redlog.data.executeExportPlan({ planId: id }), plan.plan!.id) as { ok: boolean; artifactPath?: string; error?: string }
    expect(done.ok, `export failed: ${JSON.stringify(done)}`).toBe(true)
    const dir = done.artifactPath!

    const { readFileSync } = await import('node:fs')
    const rows = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    const versions = rows.filter((row) => {
      if (row.agent_type !== 'system' || typeof row.data !== 'string') return false
      const data = JSON.parse(row.data) as { subtype?: string; changed?: Record<string, unknown> }
      return data.subtype === 'config_changed' && data.changed?.['scope.effective'] !== undefined
    })
    expect(versions.length, 'the first open wrote no scope version').toBeGreaterThan(0)
    for (const row of versions) expect(row.signature, `scope version ${String(row.id)} is unsigned`).toEqual(expect.any(String))

    const ts = verifyBundleDir(dir)
    expect(ts.exitCode, ts.problems.join('\n')).toBe(0)

    const py = ['python3', 'python'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0)
    test.skip(!py, 'no python on PATH: the bundled verifier was not run')
    const v = spawnSync(py!, [join(dir, 'redlog-verify.py'), dir], { encoding: 'utf8' })
    expect(v.status, v.stdout + v.stderr).toBe(0)
  })
})
