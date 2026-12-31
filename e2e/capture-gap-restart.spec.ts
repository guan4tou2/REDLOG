import { test, expect, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { answerPendingViaBridge, launchWithTempHome, openTestProject, openView, REPO_ROOT } from './helpers'

// #4 R12: a capture gap the app has put on the record is still there after
// the app quits and starts again, and so is one the proxy wrote to the spool
// while the app was not running (the soak in #4 saw a killed mitmdump answer
// for a moment after quit). Recovering to a fresh start must not wipe either.
//
// Real: the built app, its spool drain, its database, its Timeline and its
// export plan, across a real quit and relaunch with the same HOME. The gap
// records are written by the addon's own `_gap_record` and `_save_gaps`
// (test/fixtures/mitm-write-gap.py); no mitmdump runs and no refusal happens.

interface Row { id: string; engagementId: string; agentType: string; data: Record<string, unknown> }

function writeGap(home: string, identity: unknown, reason: string, units: number, at: number): void {
  const spool = join(home, '.redlog', 'pending')
  mkdirSync(spool, { recursive: true })
  const run = spawnSync('python3', ['test/fixtures/mitm-write-gap.py', spool, JSON.stringify(identity), reason, String(units), String(at - 500), String(at)],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10_000 })
  expect(run.status, run.stderr).toBe(0)
}

const gaps = (page: Page): Promise<Row[]> => page.evaluate(() =>
  window.redlog.events.query({ agentType: 'scanner', limit: -1 })
    .then((rows: Row[]) => rows.filter(row => row.data.subtype === 'capture_gap')))

const pendingFiles = (home: string): string[] => {
  const dir = join(home, '.redlog', 'pending')
  return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.json')) : []
}

/** Open the project the way the operator does after a start: pick it, and
 *  let the shell mount it. The open runs the spool drain. */
async function openProject(page: Page, id: string): Promise<void> {
  await page.evaluate(projectId => window.redlog.project.open(projectId), id)
  await page.reload()
  await page.waitForSelector('[data-testid="view-root"][data-view="search"]', { timeout: 15_000 })
}

test('#4 R12 a capture gap on the record, and one spooled while the app was down, are both there after a restart', async () => {
  const spawnCheck = spawnSync('python3', ['--version'])
  test.skip(spawnCheck.status !== 0, 'Requires python3 to run the addon gap writer')
  test.setTimeout(120_000)
  let { app, page, tmpHome } = await launchWithTempHome()
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const project = await openTestProject(page, 'e2e-gap-restart')
    const identity = JSON.parse(readFileSync(join(tmpHome, '.redlog', 'active-identity.json'), 'utf8'))
    expect(identity.engagementId).toBe(project.id)

    // A queue-full gap reaches the record through the drain that runs at open.
    writeGap(tmpHome, identity, 'queue-full', 3, Date.now())
    await page.evaluate(() => window.redlog.project.close())
    await openProject(page, project.id)
    await expect.poll(async () => (await gaps(page)).length, { timeout: 30_000 }).toBe(1)
    const [onRecord] = await gaps(page)
    expect(onRecord).toMatchObject({ engagementId: project.id, data: { reason: 'queue-full', skipped_units: 3, capture_delivery: 'not-queued' } })
    expect(pendingFiles(tmpHome)).toEqual([])

    // Quit. While the app is down the proxy leaves one more.
    await app.close()
    writeGap(tmpHome, identity, 'proxy-stopped', 2, Date.now())
    expect(pendingFiles(tmpHome)).toHaveLength(1)

    const restarted = await launchWithTempHome(undefined, { home: tmpHome })
    app = restarted.app
    page = restarted.page
    await openProject(page, project.id)
    await expect.poll(async () => (await gaps(page)).length, { timeout: 30_000 }).toBe(2)
    const after = await gaps(page)
    // The first is the same row, unchanged; the second is in the same project.
    expect(after.find(g => g.id === onRecord.id)).toEqual(onRecord)
    expect(after.find(g => g.data.reason === 'proxy-stopped')).toMatchObject({
      engagementId: project.id, data: { skipped_units: 2, capture_delivery: 'not-sent' } })
    expect(pendingFiles(tmpHome)).toEqual([])
    const chain = await page.evaluate(() => window.redlog.chain.verify())
    expect(chain.ok, JSON.stringify(chain)).toBe(true)

    // The Feed stays mounted behind it and has the same words, hence `visible`.
    // The Timeline shows both, in the words the operator reads.
    await openView(page, 'timeline')
    await expect(page.getByText('[gap] 3 HTTP events refused at a full proxy queue').filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('[gap] 2 HTTP events not sent: the proxy stopped first').filter({ visible: true }).first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('gap-restart-timeline.png') })

    // And an export made after the restart discloses both, with their counts.
    // A gap has no target, so in a project with no scope it is a row nobody
    // has answered for (question `kind:network`), and until it is delivered
    // the plan's gap count leaves it out. That is the delivery rule, not the
    // restart: this answers "deliver" and then reads the counts.
    const request = { format: 'json' }
    const first = await page.evaluate(r => window.redlog.data.resolveExportPlan(r), request) as
      { ok: boolean; plan?: { counts: { unanswered: number; captureGaps?: unknown[] }; questions: Array<{ key: string; count: number }> } }
    console.log(`[R12] before answering: unanswered ${first.plan?.counts.unanswered}, questions ${JSON.stringify(first.plan?.questions)}, captureGaps ${JSON.stringify(first.plan?.counts.captureGaps)}`)
    await answerPendingViaBridge(page, request)
    const plan = await page.evaluate(r => window.redlog.data.resolveExportPlan(r), request) as
      { ok: boolean; plan?: { counts: { unanswered: number; captureGaps?: Array<{ reason: string; gaps: number; skippedUnits: number; unknownAmount: number }> } } }
    expect(plan.ok).toBe(true)
    expect(plan.plan!.counts.unanswered).toBe(0)
    expect(plan.plan!.counts.captureGaps).toEqual([
      { reason: 'proxy-stopped', gaps: 1, skippedUnits: 2, unknownAmount: 0 },
      { reason: 'queue-full', gaps: 1, skippedUnits: 3, unknownAmount: 0 }
    ])
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
    rmSync(tmpHome, { recursive: true, force: true })
  }
})
