import { test, expect, type Page } from '@playwright/test'
import crypto from 'crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { launchWithTempHome, openView, resizeMainWindow } from './helpers'

// Spec 073 US6-3, US6-4, FR-031, FR-032 (T052), on the built app: archive a
// closed project from the picker; opening it is a read-only session that says
// so once, refuses a write through the API, a settings save and the handoff
// directory, and leaves the database and WAL bytes as they were. Unarchive
// makes the next open an ordinary one again.

const sha = (file: string): string | null => existsSync(file) ? crypto.createHash('sha256').update(readFileSync(file)).digest('hex') : null

async function shoot(page: Page, app: Parameters<typeof resizeMainWindow>[0], name: string, outputPath: (n: string) => string): Promise<void> {
  for (const [size, width, height] of [['desktop', 1600, 1000], ['narrow', 800, 700]] as const) {
    await resizeMainWindow(app, width, height)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await page.screenshot({ path: outputPath(`${name}-${size}.png`) })
  }
}

test('archive: read-only open refuses API, settings and handoff writes, bytes unchanged; unarchive restores', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const redlog = join(tmpHome, '.redlog')
    // Read at each call: the token file is written when a project opens.
    const base = (): string => `http://127.0.0.1:${readFileSync(join(redlog, 'api-port'), 'utf8').trim()}`
    const headers = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(redlog, 'api-token'), 'utf8').trim()}` })
    const post = (command: string): Promise<Response> => fetch(`${base()}/api/events/seed`, { method: 'POST', headers: headers(), body: JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command, terminalId: 'arch-t', pid: 1 } }) })

    const project = await page.evaluate(async () => {
      await window.redlog.project.create('Live Lab')
      await window.redlog.project.close()
      const p = await window.redlog.project.create('Archive Lab')
      return { id: p.id, path: p.path }
    })
    for (const c of ['whoami', 'id', 'hostname']) {
      const r = await post(c)
      expect(r.ok, `${r.status} ${await r.text()}`).toBe(true)
    }
    await page.evaluate(() => window.redlog.project.close())
    await page.reload()

    const row = page.getByTestId('project-row').filter({ has: page.getByRole('button', { name: 'Archive Lab', exact: true }) })
    await expect(row.getByTestId('project-archived')).toHaveCount(0)
    await row.locator('[data-project-actions]').click()
    await page.getByRole('menuitem', { name: 'Archive' }).click()
    await expect(row.getByTestId('project-archived')).toHaveText('Archived')
    expect(existsSync(join(project.path, 'ARCHIVED'))).toBe(true)

    const files = { db: join(project.path, 'timeline.db'), wal: join(project.path, 'timeline.db-wal'), config: join(project.path, 'config.yaml') }
    const before = { db: sha(files.db), wal: sha(files.wal), config: sha(files.config) }

    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await expect(row.getByTestId('project-archived')).toHaveText(locale === 'en' ? 'Archived' : '已封存')
      await shoot(page, app, `archive-picker-${locale}`, (n) => testInfo.outputPath(n))
    }
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()

    // A handoff file for the archived project, waiting in the spool.
    const config = readFileSync(files.config, 'utf8')
    const engagementId = /engagement:\s*\n\s+id:\s*(\S+)/.exec(config)?.[1]
    const operatorId = /operator:\s*\n\s+id:\s*(\S+)/.exec(config)?.[1]
    expect(engagementId && operatorId).toBeTruthy()
    const spool = join(redlog, 'pending')
    mkdirSync(spool, { recursive: true })
    const handoff = join(spool, `9999-archive-${Date.now()}.json`)
    writeFileSync(handoff, JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command: 'cat /etc/passwd', terminalId: 'spool-t', pid: 2 }, _identity: { engagementId, operatorId } }))

    await row.getByRole('button', { name: 'Archive Lab', exact: true }).click()
    await expect(page.getByTestId('recording-status-readonly')).toHaveText('Read-only')
    await openView(page, 'dashboard')
    await expect(page.getByTestId('capture-read-only')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Launch capture browser' })).toHaveCount(0)
    expect(await page.evaluate(() => window.redlog.project.active())).toMatchObject({ id: project.id, readOnly: true })
    expect(existsSync(join(redlog, 'active-identity.json'))).toBe(false)

    // UI v2 §10.2: the top row says read-only in words, and the page controls
    // that write stay in place, disabled, with the reason.
    await expect(page.getByTestId('recording-status-readonly')).toHaveText('Read-only')
    await openView(page, 'evidence')
    await expect(page.getByTestId('evidence-add-file')).toBeDisabled()
    await expect(page.getByTestId('evidence-add-file')).toHaveAttribute('title', 'A read-only project cannot be changed')
    await openView(page, 'targets')
    for (const id of ['scope-rules-input', 'scope-import']) {
      await expect(page.getByTestId(id), id).toBeDisabled()
      await expect(page.getByTestId(id), id).toHaveAttribute('title', 'A read-only project cannot be changed')
    }
    // The terminal stays in the recording popover, disabled, and no drawer opens.
    await page.getByTestId('recording-status').click()
    await expect(page.getByTestId('recording-popover-terminal')).toBeDisabled()
    await expect(page.getByTestId('recording-popover-terminal')).toHaveAttribute('title', 'A read-only project cannot be changed')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('terminal-drawer')).toHaveCount(0)
    // Main refuses the Targets and Screenshots writes by name, whatever the
    // page draws: the current target (set and cleared), adding to the scope,
    // and a screenshot. The config's bytes are checked again at close.
    expect(await page.evaluate(() => window.redlog.targetContext.set('10.0.0.9'))).toEqual({ ok: false, target: null, error: 'project-archived' })
    expect(await page.evaluate(() => window.redlog.targetContext.set(null))).toEqual({ ok: false, target: null, error: 'project-archived' })
    // TargetView names the open project; a call that does not is refused by
    // the identity check before the archive is looked at.
    expect(await page.evaluate((id) => window.redlog.scope.addTarget('10.0.1.7', { expectProjectId: id }), project.id)).toEqual({ ok: false, error: 'project-archived' })
    expect(await page.evaluate(() => window.redlog.scope.addTarget('10.0.1.7'))).toEqual({ ok: false, error: 'project-changed' })
    expect(await page.evaluate(() => window.redlog.screenshot.capture())).toBeNull()
    expect(existsSync(join(project.path, 'screenshots')) ? readdirSync(join(project.path, 'screenshots')) : []).toEqual([])
    await openView(page, 'dashboard')

    // The API is closed for an archived project: the write is refused before
    // it reaches the database.
    expect((await post('nmap 10.0.0.1')).status).toBe(503)
    // Settings: refused by the config store, a no-op save included, and the
    // capture browser and proxy do not start.
    expect(await page.evaluate(async () => window.redlog.config.save(await window.redlog.config.get()))).toBe(false)
    expect(await page.evaluate(() => window.redlog.config.patch({ ops: [{ path: ['retention', 'casts', 'keepDays'], value: 1 }] }))).toMatchObject({ ok: false, reason: 'project-archived' })

    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await expect(page.getByTestId('recording-status-readonly')).toHaveText(locale === 'en' ? 'Read-only' : '唯讀')
      await shoot(page, app, `archive-session-${locale}`, (n) => testInfo.outputPath(n))
    }
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))

    await page.evaluate(() => window.redlog.project.close())
    expect({ db: sha(files.db), wal: sha(files.wal), config: sha(files.config) }).toEqual(before)
    expect(existsSync(handoff)).toBe(true)

    // Unarchive: the next open records again and takes its handoff file.
    await page.reload()
    await row.locator('[data-project-actions]').click()
    await page.getByRole('menuitem', { name: 'Unarchive' }).click()
    await expect(row.getByTestId('project-archived')).toHaveCount(0)
    expect(existsSync(join(project.path, 'ARCHIVED'))).toBe(false)
    const log = readFileSync(join(project.path, 'archive-log.jsonl'), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { action: string }).action)
    expect(log).toEqual(['archived', 'unarchived'])
    await row.getByRole('button', { name: 'Archive Lab', exact: true }).click()
    await expect(page.getByTestId('recording-status')).toHaveAttribute('data-recording', 'on')
    await expect(page.getByTestId('recording-status-readonly')).toHaveCount(0)
    expect((await post('nmap 10.0.0.2')).ok).toBe(true)
    await expect.poll(() => existsSync(handoff), { timeout: 45_000 }).toBe(false)
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
  }
})
