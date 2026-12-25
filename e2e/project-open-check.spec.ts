import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'crypto'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import Database from 'better-sqlite3'
import { launchWithTempHome, resizeMainWindow } from './helpers'
import { damageIndexRepairably } from '../test/helpers/db-damage'

// Spec 073 FR-039a, on the built app: an open waits for the database check in
// the integrity worker, and the picker says so (size, time so far, Cancel).
// Cancel leaves the project closed and its files as they were; a rebuild of a
// damaged index says it cannot be cancelled, and the project opens after it.
// REDLOG_E2E_INTEGRITY_HOLD_MS makes the worker pause before each phase, so
// the states stay on screen long enough to look at.

const HOLD_MS = 8000
const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')

async function shoot(page: Page, app: Parameters<typeof resizeMainWindow>[0], name: string, outputPath: (n: string) => string): Promise<void> {
  for (const [size, width, height] of [['desktop', 1600, 1000], ['narrow', 800, 700]] as const) {
    await resizeMainWindow(app, width, height)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await page.screenshot({ path: outputPath(`${name}-${size}.png`) })
  }
}

test('the picker shows the database check, Cancel stops it, and a rebuild opens the project', async ({}, testInfo) => {
  test.setTimeout(240_000)
  process.env.REDLOG_E2E_INTEGRITY_HOLD_MS = String(HOLD_MS)
  const launched = await launchWithTempHome().finally(() => { delete process.env.REDLOG_E2E_INTEGRITY_HOLD_MS })
  const { app, page, tmpHome } = launched
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const redlog = join(tmpHome, '.redlog')
    const base = (): string => `http://127.0.0.1:${readFileSync(join(redlog, 'api-port'), 'utf8').trim()}`
    const headers = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(redlog, 'api-token'), 'utf8').trim()}` })
    // create opens the project in-process (a new database), with no wait.
    const project = await page.evaluate(async () => {
      const p = await window.redlog.project.create('Check Lab')
      return { id: p.id, path: p.path }
    })
    for (let i = 0; i < 400; i++) {
      const body = JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command: `echo ${i} ${'x'.repeat(600)}`, terminalId: 'chk', pid: 1 } })
      expect((await fetch(`${base()}/api/events/seed`, { method: 'POST', headers: headers(), body })).ok).toBe(true)
    }
    await page.evaluate(() => window.redlog.project.close())
    const dbPath = join(project.path, 'timeline.db')
    const checkpoint = (): void => { const c = new Database(dbPath); c.pragma('wal_checkpoint(TRUNCATE)'); c.close() }
    checkpoint()
    const files = (): Record<string, string> => Object.fromEntries(['timeline.db', 'config.yaml'].map((f) => [f, sha(join(project.path, f))]))
    const row = page.getByTestId('project-row').filter({ has: page.getByRole('button', { name: 'Check Lab', exact: true }) })
    const panel = page.getByTestId('project-open-check')

    for (const locale of ['en', 'zh-TW'] as const) {
      const before = files()
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await row.getByRole('button', { name: 'Check Lab', exact: true }).click()
      await expect(panel).toBeVisible()
      await expect(panel).toHaveAttribute('data-phase', 'checking')
      await expect(panel).toContainText(locale === 'en' ? 'Checking the database of Check Lab' : '開啟前正在檢查 Check Lab 的資料庫')
      await shoot(page, app, `open-checking-${locale}`, (n) => testInfo.outputPath(n))
      await panel.getByRole('button', { name: locale === 'en' ? 'Cancel' : '取消' }).click()
      await expect(page.getByText(locale === 'en' ? 'Did not open Check Lab' : '沒有開啟 Check Lab')).toBeVisible()
      await expect(panel).toHaveCount(0)
      await shoot(page, app, `open-cancelled-${locale}`, (n) => testInfo.outputPath(n))
      expect(await page.evaluate(() => window.redlog.project.active())).toBeNull()
      expect(files()).toEqual(before)
      expect(existsSync(join(project.path, 'integrity-log.jsonl'))).toBe(false)
    }

    for (const [i, locale] of (['en', 'zh-TW'] as const).entries()) {
      damageIndexRepairably(dbPath)
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await row.getByRole('button', { name: 'Check Lab', exact: true }).click()
      await expect(panel).toHaveAttribute('data-phase', 'repairing', { timeout: HOLD_MS + 10_000 })
      await expect(panel).toContainText(locale === 'en' ? 'This step cannot be cancelled.' : '這個步驟無法取消。')
      await expect(panel.getByRole('button')).toHaveCount(0)
      await shoot(page, app, `open-repairing-${locale}`, (n) => testInfo.outputPath(n))
      await expect(page.getByTestId('status-bar-recording')).toBeVisible({ timeout: HOLD_MS + 20_000 })
      const log = readFileSync(join(project.path, 'integrity-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { ok: boolean; indexes: string[] })
      expect(log).toHaveLength(i + 1)
      expect(log[i]).toMatchObject({ ok: true, indexes: ['idx_events_ts'] })
      await page.evaluate(() => window.redlog.project.close())
      checkpoint()
    }
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
  }
})
