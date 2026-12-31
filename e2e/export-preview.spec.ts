import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync, readFileSync, chmodSync, statSync, readdirSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { checkSourceRecovery } from './source-recovery'
import { launchWithTempHome, openTestProject, answerPendingInDialog, openExportDetails } from './helpers'

test.describe.serial('approved export plan', () => {
  let app: ElectronApplication
  let page: Page
  let tmpHome: string

  test.beforeAll(async () => {
    const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
    app = launched.app
    page = launched.page
    tmpHome = launched.tmpHome
    if (process.env.REDLOG_PACKAGED_APP) expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'e2e-export-plan')
  })

  test.afterAll(async () => {
    if (app) await app.close()
  })

  test('connects the external source before handing off its evidence', async () => {
    test.skip(process.platform === 'win32', 'POSIX source acceptance; export cases below still run on Windows')
    test.setTimeout(60_000)
    await checkSourceRecovery(app, page, tmpHome)
  })

  test('previews and executes the same approved JSON plan', async () => {
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(page.getByLabel('Export range', { exact: true })).toHaveValue('all')
    // Closed: the format, the numbers and the button. CI uploads
    // test-results/visual/ on every run (e2e-visual-<n>).
    const shot = async (name: string): Promise<void> => {
      const png = await (await app.browserWindow(page)).evaluate(async (w) => (await w.webContents.capturePage()).toPNG().toString('base64'))
      mkdirSync(join('test-results', 'visual', 'export'), { recursive: true })
      writeFileSync(join('test-results', 'visual', 'export', name), Buffer.from(png, 'base64'))
    }
    await expect(page.getByTestId('export-preview-included')).toBeVisible()
    await expect(page.getByTestId('export-unanswered')).toBeVisible()
    // The numbers are one column: Unanswered ends where Included does.
    const ends = await page.evaluate(() => ['export-preview-included', 'export-inclusion-unanswered']
      .map((id) => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().right))
    expect(Math.abs(ends[0] - ends[1])).toBeLessThan(3)
    await expect(page.getByText('Plan fingerprint')).toBeHidden()
    await shot('closed.png')
    await openExportDetails(page)
    await expect(page.getByText('Plan fingerprint')).toBeVisible()
    await shot('details.png')
    await expect(page.getByTestId('export-preview-subset')).toHaveText('Entire approved snapshot')
    await expect(page.getByTestId('export-format-bundle')).toHaveAttribute('aria-pressed', 'true')
    await page.getByLabel('Other formats', { exact: true }).selectOption('json')
    const fingerprint = await page.getByText(/^[a-f0-9]{12}$/).textContent()
    expect(fingerprint).toMatch(/^[a-f0-9]{12}$/)
    await page.getByTestId('export-confirm').click()
    await expect(page.getByTestId('export-completed-counts')).toContainText(/Included\s*[1-9]\d*/)
    await page.getByRole('button', { name: 'Close', exact: true }).last().click()
  })

  test('finds the last result after a reload and reports a removed file without losing the result', async () => {
    const delivery = await page.evaluate(async () => {
      const result = await window.redlog.data.recentExport()
      if (!result.ok || !result.delivery) throw new Error('completed result missing')
      return result.delivery
    })
    await page.reload()
    await page.getByLabel('Export', { exact: true }).click()
    await page.getByTestId('export-recent').click()
    await expect(page.getByTestId('export-completed')).toContainText(delivery.artifactPath)
    await expect(page.getByTestId('export-completed-counts')).toContainText(/Included\s*[1-9]\d*/)
    await page.keyboard.press('Escape')
    const held = delivery.artifactPath + '.held'
    renameSync(delivery.artifactPath, held)
    try {
      await page.getByLabel('Export', { exact: true }).click()
      await page.getByTestId('export-recent').click()
      await expect(page.getByTestId('export-completed')).toContainText('The exported file has been removed')
      await expect(page.getByTestId('export-reveal')).toBeDisabled()
      await page.keyboard.press('Escape')
    } finally { renameSync(held, delivery.artifactPath) }
  })

  // The current export UI is a fixed dialog. Measure its actual viewport
  // bounds and hit targets; old title-bar dropdown ancestry is no longer its
  // contract. Use client rects consistently under body zoom.
  test('keeps the dialog and its actions inside the viewport', async () => {
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const panel = page.getByTestId('export-dialog')
    await expect(panel).toBeVisible()
    // The action bar renders once the preview has loaded, which under a full
    // run's load comes after the panel itself.
    await expect(panel.getByTestId('export-confirm')).toBeVisible()
    const fit = await panel.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const confirm = el.querySelector('[data-testid="export-confirm"]')!
      const action = confirm.getBoundingClientRect()
      const hit = document.elementFromPoint(action.x + action.width / 2, action.y + action.height / 2)
      const viewport = document.documentElement
      return {
        inside: rect.left >= 0 && rect.top >= 0 && rect.right <= viewport.clientWidth && rect.bottom <= viewport.clientHeight,
        actionInside: action.bottom <= rect.bottom && action.top >= rect.top,
        clickable: confirm === hit || confirm.contains(hit)
      }
    })
    expect(fit).toEqual({ inside: true, actionInside: true, clickable: true })
    await page.keyboard.press('Escape')
  })

  test('keeps the focused attachment above the action bar in a small window', async () => {
    const project = await page.evaluate(async () => {
      const active = await window.redlog.project.active()
      return (await window.redlog.project.list()).find(p => p.id === active?.id)!
    })
    mkdirSync(join(project.path, 'artifacts'), { recursive: true })
    writeFileSync(join(project.path, 'artifacts', 'focus.txt'), 'focus evidence')
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const seeded = await fetch(base + '/api/events/seed', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()}` },
      body: JSON.stringify({ agent_type: 'file_transfer', data: { subtype: 'artifact_added', stored: 'artifacts/focus.txt' } })
    })
    expect(seeded.ok).toBe(true)
    const win = await app.browserWindow(page)
    await win.evaluate(w => w.setSize(800, 850))
    await page.getByLabel('Export', { exact: true }).click()
    await page.getByTestId('export-format-bundle').click()
    // FR-027: the artifact's row has no target, so its file is listed only
    // once the operator has answered for it.
    await answerPendingInDialog(page)
    await openExportDetails(page)
    const checkbox = page.getByLabel('artifacts/focus.txt', { exact: true })
    await checkbox.focus()
    await page.keyboard.press('Space')
    await expect(checkbox).not.toBeChecked()
    await expect(checkbox).toBeFocused()
    const visible = await checkbox.evaluate(el => {
      const actions = document.querySelector('[data-testid="export-confirm"]')!.parentElement!
      const rect = el.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= actions.getBoundingClientRect().top + 1
    })
    expect(visible, 'focused attachment is covered by the action bar').toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.getByLabel('Export', { exact: true })).toBeFocused()
  })

  test('keeps a failed write visible and retries the selection without losing source evidence', async () => {
    test.skip(process.platform === 'win32', 'This case uses POSIX directory permissions; Windows ACL acceptance is separate')
    // root writes through a 0555 directory, so the write this case needs to
    // fail succeeds: in a container run as root it reported a defect that
    // was not there.
    test.skip(process.getuid?.() === 0, 'root ignores directory permissions, so the write cannot be made to fail this way')
    const project = await page.evaluate(async () => {
      const active = await window.redlog.project.active()
      return (await window.redlog.project.list()).find(p => p.id === active?.id)!
    })
    const exports = join(project.path, 'exports')
    mkdirSync(exports, { recursive: true })
    const mode = statSync(exports).mode & 0o777
    const filesBefore = readdirSync(exports).sort()
    const evidenceBefore = await page.evaluate(async () => (await window.redlog.events.query({ limit: -1 })).map(e => e.id))
    await page.getByLabel('Export', { exact: true }).click()
    await page.getByLabel('Other formats', { exact: true }).selectOption('json')
    await expect(page.getByLabel('Export range', { exact: true })).toHaveValue('all')
    await expect(page.getByTestId('export-confirm')).toBeEnabled()
    try {
      chmodSync(exports, 0o555)
      await page.getByTestId('export-confirm').click()
      const error = page.getByTestId('export-run-error')
      await expect(error).toContainText(/EACCES|permission denied/i)
      await expect(page.getByTestId('export-dialog')).toBeVisible()
      await expect(page.getByLabel('Other formats', { exact: true })).toHaveValue('json')
      await expect(page.getByLabel('Export range', { exact: true })).toHaveValue('all')
      expect(readdirSync(exports).sort()).toEqual(filesBefore)
      chmodSync(exports, mode)
      await error.getByRole('button').click()
      await expect(error).toHaveCount(0)
      await expect(page.getByTestId('export-confirm')).toBeEnabled()
      await page.getByTestId('export-confirm').click()
      await expect(page.getByTestId('export-completed')).toBeVisible()
      await page.getByRole('button', { name: 'Close', exact: true }).last().click()
      const newFiles = readdirSync(exports).filter(f => !filesBefore.includes(f) && f.endsWith('.json') && !f.endsWith('.manifest.json'))
      expect(newFiles).toHaveLength(1)
      const delivered = JSON.parse(readFileSync(join(exports, newFiles[0]), 'utf8'))
      const manifest = JSON.parse(readFileSync(join(exports, `${newFiles[0]}.manifest.json`), 'utf8'))
      expect(delivered.exportPlan.fingerprint).toBe(manifest.exportPlan.fingerprint)
      expect(delivered.events.length).toBe(manifest.actualCounts.included)
      const evidenceAfter = await page.evaluate(async () => (await window.redlog.events.query({ limit: -1 })).map(e => e.id))
      for (const id of evidenceBefore) expect(evidenceAfter).toContain(id)
    } finally { chmodSync(exports, mode) }
  })

  test('refuses a missing approved attachment and keeps it selected after recovery', async () => {
    const project = await page.evaluate(async () => {
      const active = await window.redlog.project.active()
      return (await window.redlog.project.list()).find(p => p.id === active?.id)!
    })
    const artifact = join(project.path, 'artifacts', 'focus.txt')
    const held = artifact + '.held'
    const original = readFileSync(artifact)
    await page.getByLabel('Export', { exact: true }).click()
    await page.getByTestId('export-format-bundle').click()
    await expect(page.getByLabel('Export range', { exact: true })).toHaveValue('all')
    await openExportDetails(page)
    const checkbox = page.getByLabel('artifacts/focus.txt', { exact: true })
    await checkbox.check()
    await expect(page.getByTestId('export-confirm')).toBeEnabled()
    try {
      renameSync(artifact, held)
      await page.getByTestId('export-confirm').click()
      const error = page.getByTestId('export-run-error')
      await expect(error).toContainText('source-unavailable')
      await expect(page.getByTestId('export-dialog')).toBeVisible()
      renameSync(held, artifact)
      await error.getByRole('button').click()
      await expect(error).toHaveCount(0)
      await expect(checkbox).toBeChecked()
      await expect(page.getByTestId('export-confirm')).toBeEnabled()
      expect(readFileSync(artifact)).toEqual(original)
      await page.keyboard.press('Escape')
    } finally { if (existsSync(held)) renameSync(held, artifact) }
  })

  test('rejects an approved plan after the active project changes', async () => {
    const outcome = await page.evaluate(async () => {
      const api = (window as unknown as { redlog: {
        data: {
          resolveExportPlan: (request: { format: 'json' }) => Promise<{ ok: boolean; plan?: { id: string } }>
          executeExportPlan: (input: { planId: string }) => Promise<{ ok: boolean; error?: string }>
        }
        project: {
          create: (name: string) => Promise<{ id: string }>
          open: (id: string) => Promise<unknown>
        }
      } }).redlog
      const resolved = await api.data.resolveExportPlan({ format: 'json' })
      if (!resolved.ok || !resolved.plan) return { ok: false, error: 'resolve-failed' }
      const other = await api.project.create('e2e-export-other')
      await api.project.open(other.id)
      return api.data.executeExportPlan({ planId: resolved.plan.id })
    })
    expect(outcome).toMatchObject({ ok: false, error: 'project-changed' })
  })
})
