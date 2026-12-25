import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'crypto'
import { existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeSync, closeSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { launchWithTempHome, resizeMainWindow } from './helpers'

// Spec 073 FR-039a (owner, 2026-12-25), on the built app: a project whose
// database is damaged is not opened and says why; "Recover into a copy…"
// writes the readable rows into a new folder with a report and leaves the
// project's own files as they were. The native folder picker is the one thing
// replaced.

const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')

async function shoot(page: Page, app: Parameters<typeof resizeMainWindow>[0], name: string, outputPath: (n: string) => string): Promise<void> {
  for (const [size, width, height] of [['desktop', 1600, 1000], ['narrow', 800, 700]] as const) {
    await resizeMainWindow(app, width, height)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await page.screenshot({ path: outputPath(`${name}-${size}.png`) })
  }
}

/** Overwrite the header of a leaf page of the events table: its rows can no longer be read. */
function damageEvents(dbPath: string): void {
  const d = new Database(dbPath, { readonly: true })
  const pages = d.prepare(`SELECT pageno FROM dbstat WHERE name = 'events' AND pagetype = 'leaf' ORDER BY pageno`).all() as Array<{ pageno: number }>
  const size = d.pragma('page_size', { simple: true }) as number
  d.close()
  const fd = openSync(dbPath, 'r+')
  try { writeSync(fd, Buffer.alloc(200, 0xa5), 0, 200, (pages[Math.floor(pages.length / 2)].pageno - 1) * size) } finally { closeSync(fd) }
}

test('a damaged project is not opened, and is recovered into a copy with a report', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  const dest = mkdtempSync(join(tmpdir(), 'redlog-e2e-recover-'))
  const answerDialog = (dir: string): Promise<void> => app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d as string] })
  }, dir)
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const redlog = join(tmpHome, '.redlog')
    const base = (): string => `http://127.0.0.1:${readFileSync(join(redlog, 'api-port'), 'utf8').trim()}`
    const headers = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(redlog, 'api-token'), 'utf8').trim()}` })
    const project = await page.evaluate(async () => {
      const p = await window.redlog.project.create('Damage Lab')
      return { id: p.id, path: p.path }
    })
    for (let i = 0; i < 60; i++) {
      const body = JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command: `echo ${i} ${'x'.repeat(500)}`, terminalId: 'dmg', pid: 1 } })
      expect((await fetch(`${base()}/api/events/seed`, { method: 'POST', headers: headers(), body })).ok).toBe(true)
    }
    await page.evaluate(() => window.redlog.project.close())
    const dbPath = join(project.path, 'timeline.db')
    // Closed: its WAL is checkpointed into the file, which is what is damaged.
    const c = new Database(dbPath); c.pragma('wal_checkpoint(TRUNCATE)'); c.close()
    damageEvents(dbPath)
    const before = sha(dbPath)

    const row = page.getByTestId('project-row').filter({ has: page.getByRole('button', { name: 'Damage Lab', exact: true }) })
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await row.getByRole('button', { name: 'Damage Lab', exact: true }).click()
      await expect(page.getByText(locale === 'en' ? 'The project database is damaged' : '專案資料庫已損壞', { exact: false })).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('status-bar-recording')).toHaveCount(0)
      expect(sha(dbPath)).toBe(before)
      await shoot(page, app, `open-refused-damaged-${locale}`, (n) => testInfo.outputPath(n))
    }

    const sizes = Object.fromEntries(readdirSync(project.path).filter((f) => f.startsWith('timeline.db') || f === 'config.yaml').map((f) => [f, sha(join(project.path, f))]))
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await answerDialog(dest)
      await row.locator('[data-project-actions]').click()
      await page.getByRole('menuitem', { name: locale === 'en' ? 'Recover into a copy…' : '復原到副本…' }).click()
      await expect(page.getByText(locale === 'en' ? 'Recovered Damage Lab into a copy' : '已把 Damage Lab 復原到副本')).toBeVisible({ timeout: 60_000 })
      await expect(page.getByText(locale === 'en' ? 'Breaks in the chain: 1' : '證據鏈斷點：1', { exact: false })).toBeVisible()
      await shoot(page, app, `recovered-${locale}`, (n) => testInfo.outputPath(n))
      // A second copy in the same second would have the same name.
      await page.waitForTimeout(1100)
    }
    const copies = readdirSync(dest)
    expect(copies).toHaveLength(2)
    const report = JSON.parse(readFileSync(join(dest, copies[0], 'recovery-report.json'), 'utf8')) as { tables: Array<{ name: string; kept: number; unreadable: unknown[] }>; chain: { breaks: unknown[] } }
    const events = report.tables.find((t) => t.name === 'events')!
    expect(events.unreadable.length).toBe(1)
    expect(events.kept).toBeGreaterThan(0)
    expect(report.chain.breaks).toHaveLength(1)
    expect(existsSync(join(dest, copies[0], 'redlog-backup.json'))).toBe(true)
    // The project's own files are as they were.
    for (const [f, h] of Object.entries(sizes)) expect(sha(join(project.path, f)), f).toBe(h)
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
    rmSync(dest, { recursive: true, force: true })
  }
})
