import { test, expect, type Page } from '@playwright/test'
import crypto from 'crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { launchWithTempHome, resizeMainWindow } from './helpers'

// Spec 073 FR-038, FR-039 (T056), on the built app: back up a closed project
// from the picker into a folder, delete the project, restore the backup as a
// new project whose chain verifies, and refuse a second restore of the same
// engagement. The native folder picker is the one thing replaced.

const sha = (file: string): string => crypto.createHash('sha256').update(readFileSync(file)).digest('hex')

async function shoot(page: Page, app: Parameters<typeof resizeMainWindow>[0], name: string, outputPath: (n: string) => string): Promise<void> {
  for (const [size, width, height] of [['desktop', 1600, 1000], ['narrow', 800, 700]] as const) {
    await resizeMainWindow(app, width, height)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await page.screenshot({ path: outputPath(`${name}-${size}.png`) })
  }
}

test('backup and restore: snapshot with manifest, restore as a new project, refuse the same engagement twice', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  const dest = mkdtempSync(join(tmpdir(), 'redlog-e2e-backup-'))
  // The folder dialog answers after `ms`, so the busy line can be seen.
  const answerDialog = (dir: string, ms = 0): Promise<void> => app.evaluate(({ dialog }, [d, wait]) => {
    dialog.showOpenDialog = async () => { await new Promise((r) => setTimeout(r, wait as number)); return { canceled: false, filePaths: [d as string] } }
  }, [dir, ms] as const)
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const redlog = join(tmpHome, '.redlog')
    const base = (): string => `http://127.0.0.1:${readFileSync(join(redlog, 'api-port'), 'utf8').trim()}`
    const headers = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(redlog, 'api-token'), 'utf8').trim()}` })
    const post = (command: string): Promise<Response> => fetch(`${base()}/api/events/seed`, { method: 'POST', headers: headers(), body: JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command, terminalId: 'bk-t', pid: 1 } }) })

    const project = await page.evaluate(async () => {
      const p = await window.redlog.project.create('Backup Lab')
      return { id: p.id, path: p.path }
    })
    for (const c of ['whoami', 'id', 'hostname']) {
      const r = await post(c)
      expect(r.ok, `${r.status} ${await r.text()}`).toBe(true)
    }
    const walkedBefore = (await page.evaluate(() => window.redlog.chain.verify())) as { ok: boolean; walked: number }
    expect(walkedBefore.ok).toBe(true)
    await page.evaluate(() => window.redlog.project.close())
    await page.reload()

    const row = page.getByTestId('project-row').filter({ has: page.getByRole('button', { name: 'Backup Lab', exact: true }) })
    const sourceDb = sha(join(project.path, 'timeline.db'))

    // Back up. The busy line shows while main asks for the folder and copies.
    await answerDialog(dest, 2500)
    await row.locator('[data-project-actions]').click()
    await page.getByRole('menuitem', { name: 'Back up…' }).click()
    await expect(page.getByTestId('project-data-task')).toContainText('Backing up Backup Lab')
    await expect(page.getByTestId('project-restore-backup')).toBeDisabled()
    await shoot(page, app, 'backup-busy-en', (n) => testInfo.outputPath(n))
    await expect(page.getByText('Backed up Backup Lab')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('project-data-task')).toHaveCount(0)
    await shoot(page, app, 'backup-done-en', (n) => testInfo.outputPath(n))
    expect(sha(join(project.path, 'timeline.db'))).toBe(sourceDb)

    const [folder] = readdirSync(dest)
    expect(folder).toMatch(new RegExp(`^${project.id}-backup-\\d{8}-\\d{6}Z$`))
    const backupDir = join(dest, folder)
    const manifest = JSON.parse(readFileSync(join(backupDir, 'redlog-backup.json'), 'utf8')) as { files: Array<{ path: string; sha256: string }>; secrets: unknown }
    expect(manifest.secrets).toEqual({ signingKeys: 'not-included', apiToken: 'not-included' })
    for (const f of manifest.files) expect(sha(join(backupDir, ...f.path.split('/')))).toBe(f.sha256)
    expect(manifest.files.map((f) => f.path)).toContain('timeline.db')
    expect(manifest.files.map((f) => f.path)).toContain('config.yaml')
    // The project was opened, so it has its API token beside the database.
    // The backup has none (the manifest's `secrets.apiToken`).
    expect(existsSync(join(project.path, 'api-token'))).toBe(true)
    expect(manifest.files.map((f) => f.path)).not.toContain('api-token')
    expect(existsSync(join(backupDir, 'api-token'))).toBe(false)
    expect(existsSync(join(backupDir, 'timeline.db-wal'))).toBe(false)

    // Delete the project, then restore it as a new one.
    expect(await page.evaluate((id) => window.redlog.project.delete(id), project.id)).toBe(true)
    await page.reload()
    await expect(row).toHaveCount(0)
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await expect(page.getByTestId('project-restore-backup')).toHaveText(locale === 'en' ? 'Restore from backup' : '從備份還原')
      await shoot(page, app, `backup-empty-${locale}`, (n) => testInfo.outputPath(n))
    }
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()

    await answerDialog(backupDir, 1500)
    await page.getByTestId('project-restore-backup').click()
    await expect(page.getByTestId('project-data-task')).toContainText('Restoring a backup')
    await expect(page.getByText('Restored Backup Lab as a new project')).toBeVisible({ timeout: 30_000 })
    await expect(row).toHaveCount(1)
    expect(existsSync(join(project.path, 'restored-from.json'))).toBe(true)
    await shoot(page, app, 'backup-restored-en', (n) => testInfo.outputPath(n))

    // A second restore of the same engagement is refused, and says why.
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await answerDialog(backupDir)
      await page.getByTestId('project-restore-backup').click()
      await expect(page.getByRole('alert').filter({ hasText: locale === 'en' ? 'Could not restore the backup' : '無法還原備份' })).toBeVisible()
      await shoot(page, app, `backup-refused-${locale}`, (n) => testInfo.outputPath(n))
    }
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()
    expect(readdirSync(join(redlog, 'projects')).filter((n) => n.startsWith('.restore-'))).toEqual([])

    // The restored project opens, records, and its chain verifies with one more row.
    await row.getByRole('button', { name: 'Backup Lab', exact: true }).click()
    await expect(page.getByTestId('status-bar-recording')).toBeVisible()
    const restored = (await page.evaluate(() => window.redlog.chain.verify())) as { ok: boolean; walked: number }
    expect(restored.ok).toBe(true)
    expect(restored.walked).toBeGreaterThanOrEqual(walkedBefore.walked)
    expect((await post('uname -a')).ok).toBe(true)
    expect(((await page.evaluate(() => window.redlog.chain.verify())) as { ok: boolean }).ok).toBe(true)
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
    rmSync(dest, { recursive: true, force: true })
  }
})

// Spec 073 FR-039, on the built app: a restore on a computer without the
// operator's key (the key files removed stand in for another computer) writes
// a chained key change signed by a new key, shows that key's fingerprint, and
// the Evidence page names the change as not endorsed by the previous key.
test('restore on another computer: the new key\'s fingerprint is shown, and Evidence names the unendorsed change', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  const dest = mkdtempSync(join(tmpdir(), 'redlog-e2e-backup-key-'))
  const answerDialog = (dir: string): Promise<void> => app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d as string] })
  }, dir)
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const redlog = join(tmpHome, '.redlog')
    const base = (): string => `http://127.0.0.1:${readFileSync(join(redlog, 'api-port'), 'utf8').trim()}`
    const headers = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(redlog, 'api-token'), 'utf8').trim()}` })
    const post = (command: string): Promise<Response> => fetch(`${base()}/api/events/seed`, { method: 'POST', headers: headers(), body: JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command, terminalId: 'bk-k', pid: 1 } }) })
    const project = await page.evaluate(async () => {
      const p = await window.redlog.project.create('Key Lab')
      return { id: p.id, path: p.path }
    })
    for (const c of ['whoami', 'id']) expect((await post(c)).ok).toBe(true)
    await page.evaluate(() => window.redlog.project.close())
    await page.reload()
    const row = page.getByTestId('project-row').filter({ has: page.getByRole('button', { name: 'Key Lab', exact: true }) })
    await answerDialog(dest)
    await row.locator('[data-project-actions]').click()
    await page.getByRole('menuitem', { name: 'Back up…' }).click()
    await expect(page.getByText('Backed up Key Lab')).toBeVisible({ timeout: 30_000 })
    const backupDir = join(dest, readdirSync(dest)[0])

    for (const locale of ['en', 'zh-TW'] as const) {
      expect(await page.evaluate((id) => window.redlog.project.delete(id), project.id)).toBe(true)
      // Another computer: no key for this operator.
      rmSync(join(redlog, 'keys'), { recursive: true, force: true })
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await answerDialog(backupDir)
      await page.getByTestId('project-restore-backup').click()
      await expect.poll(() => existsSync(join(project.path, 'restored-from.json')), { timeout: 30_000 }).toBe(true)
      const signingKey = (JSON.parse(readFileSync(join(project.path, 'restored-from.json'), 'utf8')) as { signingKey: { kind: string; fingerprint: string; endorsed: boolean } }).signingKey
      expect(signingKey).toMatchObject({ kind: 'added', endorsed: false })
      expect(signingKey.fingerprint).toMatch(/^[0-9a-f]{64}$/)
      await expect(page.getByText(`sha256:${signingKey.fingerprint}`)).toBeVisible()
      await shoot(page, app, `restore-key-added-${locale}`, (n) => testInfo.outputPath(n))
    }

    // The restored project's Evidence page: the change, named, with the rows after it.
    await row.getByRole('button', { name: 'Key Lab', exact: true }).click()
    await expect(page.getByTestId('status-bar-recording')).toBeVisible()
    expect((await post('uname -a')).ok).toBe(true)
    await page.locator('nav [data-view-btn="evidence"]').first().click()
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await page.locator('nav [data-view-btn="evidence"]').first().click()
      await page.getByTestId('evidence-verify-line').getByRole('button', { name: locale === 'en' ? 'Verify' : '驗證' }).click()
      await expect(page.getByTestId('evidence-verify-result')).toContainText(locale === 'en' ? '1 signing key change not endorsed' : '1 次簽章金鑰變更未經背書', { timeout: 30_000 })
      await page.getByTestId('evidence-verify').getByRole('button', { name: locale === 'en' ? 'Details' : '詳情' }).click()
      await expect(page.getByTestId('evidence-verify-details')).toContainText(locale === 'en' ? 'not endorse the change' : '沒有為這次變更背書')
      await shoot(page, app, `evidence-key-change-${locale}`, (n) => testInfo.outputPath(n))
    }
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
    rmSync(dest, { recursive: true, force: true })
  }
})

// The re-review's M-new: a restored project whose pending key change cannot be
// written is not opened, and says why; with the key back it opens.
test('a restored project whose key change cannot be written is not opened, and says why', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  const dest = mkdtempSync(join(tmpdir(), 'redlog-e2e-backup-refuse-'))
  const answerDialog = (dir: string): Promise<void> => app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d as string] })
  }, dir)
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const redlog = join(tmpHome, '.redlog')
    const project = await page.evaluate(async () => {
      const p = await window.redlog.project.create('Refuse Lab')
      return { id: p.id, path: p.path }
    })
    await page.evaluate(() => window.redlog.project.close())
    await page.reload()
    const row = page.getByTestId('project-row').filter({ has: page.getByRole('button', { name: 'Refuse Lab', exact: true }) })
    await answerDialog(dest)
    await row.locator('[data-project-actions]').click()
    await page.getByRole('menuitem', { name: 'Back up…' }).click()
    await expect(page.getByText('Backed up Refuse Lab')).toBeVisible({ timeout: 30_000 })
    expect(await page.evaluate((id) => window.redlog.project.delete(id), project.id)).toBe(true)
    rmSync(join(redlog, 'keys'), { recursive: true, force: true })
    await page.reload()
    await answerDialog(join(dest, readdirSync(dest)[0]))
    await page.getByTestId('project-restore-backup').click()
    await expect.poll(() => existsSync(join(project.path, 'restored-from.json')), { timeout: 30_000 }).toBe(true)
    const events = (): number => readFileSync(join(project.path, 'restored-from.json'), 'utf8').includes('"eventId"') ? 1 : 0

    // The folder moved on before its first open: this computer has no key.
    renameSync(join(redlog, 'keys'), join(redlog, 'keys-away'))
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await row.getByRole('button', { name: 'Refuse Lab', exact: true }).click()
      await expect(page.getByText(locale === 'en' ? 'Could not open the project' : '無法開啟專案')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByText(locale === 'en' ? 'nothing was signed' : '也沒有簽任何紀錄', { exact: false })).toBeVisible()
      await expect(page.getByTestId('status-bar-recording')).toHaveCount(0)
      expect(events()).toBe(0)
      await shoot(page, app, `open-refused-key-change-${locale}`, (n) => testInfo.outputPath(n))
    }

    // The key back: the change is written on this open.
    renameSync(join(redlog, 'keys-away'), join(redlog, 'keys'))
    await page.reload()
    await row.getByRole('button', { name: 'Refuse Lab', exact: true }).click()
    await expect(page.getByTestId('status-bar-recording')).toBeVisible({ timeout: 30_000 })
    expect(events()).toBe(1)
  } finally {
    await app.close()
    rmSync(dest, { recursive: true, force: true })
  }
})
