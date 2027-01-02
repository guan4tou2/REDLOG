import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { answerPendingInDialog, launchWithTempHome, openTestProject } from './helpers'

// C3.2: an evidence bundle leaves as one `.redlog` file through the Export
// dialog, verifies once extracted, and comes back through the picker's import
// as a read-only view. The native file dialog is stubbed to the exported file.
test('an evidence bundle exports as one .redlog file and imports from it', async () => {
  test.setTimeout(120_000)
  const { app, page, tmpHome } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  const shot = async (name: string): Promise<void> => {
    const png = await (await app.browserWindow(page)).evaluate(async (w) => (await w.webContents.capturePage()).toPNG().toString('base64'))
    mkdirSync(join('test-results', 'visual', 'single-file'), { recursive: true })
    writeFileSync(join('test-results', 'visual', 'single-file', name), Buffer.from(png, 'base64'))
  }
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'e2e-single-file')
    await page.evaluate(async () => window.redlog.marker.create({ title: 'single-file-marker' }))

    await page.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(page.getByTestId('export-confirm')).toBeVisible()
    await answerPendingInDialog(page)
    await page.getByLabel('Single file (.redlog)').check()
    await expect(page.getByTestId('export-confirm')).toBeEnabled()
    await shot('export.png')
    await page.getByTestId('export-confirm').click()
    await expect(page.getByTestId('export-completed')).toContainText('.redlog', { timeout: 60_000 })
    const delivery = await page.evaluate(async () => {
      const result = await window.redlog.data.recentExport()
      return result.ok ? result.delivery : null
    })
    const file = delivery!.artifactPath
    expect(file).toMatch(/\.redlog$/)
    expect(statSync(file).isFile()).toBe(true)
    expect(readdirSync(dirname(file))).toEqual([basename(file)])
    await page.getByRole('button', { name: 'Close', exact: true }).last().click()

    const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0)
    if (python) {
      const out = join(tmpHome, 'extracted')
      expect(spawnSync(python, ['-m', 'zipfile', '-e', file, out]).status).toBe(0)
      const verified = spawnSync(python, [join(out, 'redlog-verify.py'), '--hash-only', out], { encoding: 'utf8' })
      expect(verified.status, verified.stdout + verified.stderr).toBe(0)
    }

    await app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = (async (...args: unknown[]) => {
        const options = args.at(-1) as { properties?: string[] }
        return { canceled: false, filePaths: options.properties?.includes('openFile') ? [picked] : [] }
      }) as typeof dialog.showOpenDialog
    }, file)
    await page.evaluate(async () => window.redlog.project.close())
    await page.reload()
    await page.waitForSelector('[data-testid="project-picker"]', { timeout: 30_000 })
    await page.getByTestId('project-import-bundle').click()
    await expect(page.getByTestId('import-bundle-pick-file')).toBeVisible()
    await shot('import.png')
    await page.getByTestId('import-bundle-pick-file').click()
    const banner = page.getByTestId('bundle-view-banner')
    await expect(banner).toBeVisible({ timeout: 60_000 })
    expect(await banner.getAttribute('data-category')).toBe('verified')
    await expect(page.getByText('single-file-marker').first()).toBeVisible()
    await shot('view.png')
  } finally {
    await app.close()
  }
})
