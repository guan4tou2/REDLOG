import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, openSettingsPage } from './helpers'

// C3.2(b)3: the operator ID and name are checked on the page and in main, and
// About shows this machine's signing key for the ID. Synthetic values.
test.describe('operator identity', () => {
  let app: ElectronApplication
  let page: Page
  let home: string
  test.beforeAll(async () => {
    const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
    app = launched.app; page = launched.page; home = launched.tmpHome
  })
  test.afterAll(async () => { if (app) await app.close() })

  const operator = () => page.evaluate(async () => ((await window.redlog.config.get()) as { operator: { id: string; name: string } }).operator)

  test('a refused ID or name is said and not saved, a Chinese name is saved, main refuses what the page would, and About shows the key', async () => {
    test.setTimeout(60_000)
    await openTestProject(page, 'operator-identity')
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()
    const before = await operator()
    await openView(page, 'settings')
    await openSettingsPage(page, 'scope')
    const id = page.getByLabel('ID', { exact: true }).nth(1)
    await id.fill('a/b')
    await id.blur()
    await expect(page.getByRole('alert').filter({ hasText: 'cannot hold / or' })).toBeVisible()
    await expect(id).toHaveValue('a/b')
    expect((await operator()).id).toBe(before.id)

    const name = page.getByLabel('Name', { exact: true }).nth(1)
    await name.fill('陳小明')
    await expect.poll(async () => (await operator()).name).toBe('陳小明')
    await name.fill('admin\u202e')
    await expect(page.getByRole('alert').filter({ hasText: 'text-direction' })).toBeVisible()
    await page.waitForTimeout(800)
    expect((await operator()).name).toBe('陳小明')

    // A caller that skips the page gets the same refusal from main.
    const refused = await page.evaluate(() => window.redlog.config.patch({ ops: [{ path: ['operator', 'id'], value: '../keys' }] }))
    expect(refused).toMatchObject({ ok: false, reason: 'invalid' })
    expect((await operator()).id).toBe(before.id)

    // About: this machine's key for the ID, or a line saying there is none.
    const opId = (await operator()).id
    await openSettingsPage(page, 'about')
    const block = page.getByTestId('signing-key')
    await expect(block).toContainText(opId)
    const pub = join(home, '.redlog', 'keys', `${opId}.pub`)
    // Opening the project registered the operator, which made its key.
    expect(existsSync(pub)).toBe(true)
    const pubText = readFileSync(pub, 'utf8')
    const want = createHash('sha256').update(Buffer.from(pubText.trim(), 'base64')).digest('hex')
    await expect(page.getByTestId('signing-key-fingerprint')).toHaveText(want)

    // A machine without the key says so, and showing it makes none. The key
    // file is put back afterwards: the rest of the session signs with it.
    rmSync(pub)
    await openSettingsPage(page, 'general')
    await openSettingsPage(page, 'about')
    await expect(page.getByTestId('signing-key-none')).toBeVisible()
    expect(existsSync(pub), 'showing the key does not create one').toBe(false)
    writeFileSync(pub, pubText)
  })
})
