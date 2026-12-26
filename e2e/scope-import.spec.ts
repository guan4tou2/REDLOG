import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { captureWindow, launchWithTempHome, openTestProject, openView, openSettingsPage, resizeMainWindow, REPO_ROOT } from './helpers'

// #176 on the real app: a Burp project options file imported on the Targets
// page. The native file picker is the one thing replaced (`showOpenDialog`
// answers with a synthetic fixture); the IPC, the file read, the preview, the
// save and the row it writes are the shipped code. The save must leave the
// same record a typed edit does: a `config_changed` row with a
// `scope.effective` version, `basis: 'saved'`.

const FIXTURES = join(REPO_ROOT, 'test', 'fixtures', 'scope-import')
const SHOTS = process.env.REDLOG_E2E_SHOTS

interface Row { agentType?: string; agent_type?: string; data?: { subtype?: string; basis?: string; changed?: Record<string, { to?: { targets?: string[]; excludeTargets?: string[] } }> } }

test.describe.serial('Burp and Caido scope import (#176)', () => {
  let app: ElectronApplication
  let page: Page
  let home: string

  test.beforeAll(async () => {
    const launched = await launchWithTempHome()
    app = launched.app
    page = launched.page
    home = launched.tmpHome
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'e2e-scope-import', { scope: { targets: ['acme-corp.test'] } })
  })

  test.afterAll(async () => {
    if (app) await app.close()
  })

  async function pickerReturns(filePath: string): Promise<void> {
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog
    }, filePath)
  }

  async function shot(name: string, focus?: string): Promise<void> {
    if (!SHOTS) return
    for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
      await resizeMainWindow(app, w, h)
      await page.waitForTimeout(300)
      if (focus) await page.getByTestId(focus).scrollIntoViewIfNeeded()
      await captureWindow(app, join(SHOTS, `${name}-${w}x${h}.png`))
    }
    await resizeMainWindow(app, 1600, 1000)
  }

  async function scopeVersions(): Promise<Row[]> {
    const rows = await page.evaluate(() => window.redlog.events.query({ agentType: 'system', limit: -1 })) as Row[]
    return rows.filter((r) => r.data?.subtype === 'config_changed' && r.data?.changed?.['scope.effective'] !== undefined)
  }

  test('previews a Burp file, writes nothing before confirming, then saves it as an edit', async () => {
    await openView(page, 'targets')
    const file = join(home, 'burp-advanced.json')
    copyFileSync(join(FIXTURES, 'burp-advanced.json'), file)
    await pickerReturns(file)
    // The first open records the scope it found (`basis: 'observed'`); wait for
    // that row so it is not mistaken for the import's.
    await expect.poll(async () => (await scopeVersions()).length).toBeGreaterThan(0)
    const before = (await scopeVersions()).length

    await page.getByTestId('scope-import').click()
    const preview = page.getByTestId('scope-import-preview')
    await expect(preview).toBeVisible()
    await expect(page.getByTestId('scope-import-targets').locator('li')).toHaveText(['*.acme-staging.test', '10.20.0.0/16', '*.acme-corp.test'])
    await expect(page.getByTestId('scope-import-excludes').locator('li')).toHaveText(['status.acme-corp.test'])
    await expect(page.getByTestId('scope-import-refused-rule')).toHaveCount(5)
    await expect(page.getByTestId('scope-import-already')).toHaveText('1 already in the list')
    await shot('targets-preview-en')
    expect((await scopeVersions()).length).toBe(before)
    const cfgBefore = await page.evaluate(() => window.redlog.config.get()) as { scope: { targets: string[] } }
    expect(cfgBefore.scope.targets).toEqual(['acme-corp.test'])

    await page.getByTestId('scope-import-confirm').click()
    await expect(page.getByTestId('scope-rules-note')).toContainText('Added 4')
    const cfg = await page.evaluate(() => window.redlog.config.get()) as { scope: { targets: string[]; excludeTargets: string[] } }
    expect(cfg.scope.targets).toEqual(['acme-corp.test', '*.acme-staging.test', '10.20.0.0/16', '*.acme-corp.test'])
    expect(cfg.scope.excludeTargets).toEqual(['status.acme-corp.test'])

    await expect.poll(async () => (await scopeVersions()).length).toBe(before + 1)
    const saved = (await scopeVersions()).filter((r) => r.data?.basis === 'saved')
    expect(saved).toHaveLength(1)
    const row = saved[0]
    expect(row.data?.basis).toBe('saved')
    expect(row.data?.changed?.['scope.effective']?.to).toMatchObject({ targets: cfg.scope.targets, excludeTargets: cfg.scope.excludeTargets })
    await shot('targets-added-en')

    // The same file again adds nothing, and says so.
    await page.getByTestId('scope-import').click()
    await expect(page.getByTestId('scope-import-nothing')).toBeVisible()
    await expect(page.getByTestId('scope-import-confirm')).toHaveCount(0)
    await shot('targets-nothing-en')
    await page.getByTestId('scope-import-cancel').click()
    expect((await scopeVersions()).length).toBe(before + 1)
  })

  test('names an unreadable file and writes nothing', async () => {
    const file = join(home, 'broken.json')
    writeFileSync(file, '{"target": {"scope": ')
    await pickerReturns(file)
    const before = (await scopeVersions()).length
    await page.getByTestId('scope-import').click()
    await expect(page.getByTestId('scope-rules-note')).toContainText('Scope rules not imported, the scope is unchanged. The file is not valid JSON')
    await shot('targets-error-en')
    expect((await scopeVersions()).length).toBe(before)
  })

  test('zh-TW: the same preview, with a long Caido list', async () => {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'zh-TW'))
    await page.reload()
    await page.waitForSelector('[data-testid="view-root"]')
    await openView(page, 'targets')
    const allowlist = [...Array.from({ length: 80 }, (_, i) => `h${i}.acme-corp.example`), 'app?.acme-corp.example', '*.cdn.acme-corp.example']
    const file = join(home, 'caido.json')
    writeFileSync(file, JSON.stringify({ name: 'acme', allowlist, denylist: ['status.acme-corp.example'] }))
    await pickerReturns(file)
    await page.getByTestId('scope-import').click()
    await expect(page.getByTestId('scope-import-preview')).toBeVisible()
    await expect(page.getByTestId('scope-import-targets')).toContainText('另有 30 條未顯示')
    // The header does not scroll: a long list scrolls inside the card, and the
    // buttons stay reachable in a small window.
    await resizeMainWindow(app, 800, 700)
    await expect(page.getByTestId('scope-import-confirm')).toBeInViewport()
    await resizeMainWindow(app, 1600, 1000)
    await shot('targets-preview-zh')
    await page.getByTestId('scope-import-cancel').click()
  })

  test('a Burp file set as the scope file says which of its rules are not in force', async () => {
    const file = join(home, 'scope-file-burp.json')
    copyFileSync(join(FIXTURES, 'burp-advanced.json'), file)
    await page.evaluate(async (p) => {
      const config = await window.redlog.config.get()
      await window.redlog.config.save({ ...config, scope: { ...config.scope, scopeFile: p } })
    }, file)
    for (const locale of ['en', 'zh-TW']) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await page.waitForSelector('[data-testid="view-root"]')
      await openView(page, 'settings')
      await openSettingsPage(page, 'scope')
      const dropped = page.getByTestId('scope-file-dropped')
      await expect(dropped).toBeVisible()
      await expect(dropped.getByTestId('scope-import-refused-rule')).toHaveCount(4)
      if (locale === 'en') await expect(dropped).toContainText('2 exclusion rules are not in force')
      await shot(`scope-file-dropped-${locale === 'en' ? 'en' : 'zh'}`, 'scope-file-dropped')
    }
    await page.evaluate(async () => {
      const config = await window.redlog.config.get()
      await window.redlog.config.save({ ...config, scope: { ...config.scope, scopeFile: '' } })
    })
  })

  test('create card: the preview, both locales', async () => {
    const file = join(home, 'caido-preset.json')
    copyFileSync(join(FIXTURES, 'caido-preset.json'), file)
    for (const locale of ['zh-TW', 'en']) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.evaluate(() => window.redlog.project.close())
      await page.reload()
      await expect(page.getByTestId('project-picker')).toBeVisible()
      await page.getByRole('button', { name: /Create new project|建立新專案/ }).click()
      await page.getByTestId('create-project-advanced').click()
      await pickerReturns(file)
      await page.getByRole('button', { name: /Import Profile|匯入設定檔/ }).click()
      await expect(page.getByTestId('scope-import-preview')).toBeVisible()
      await expect(page.getByTestId('scope-import-refused-rule')).toHaveCount(2)
      await expect(page.getByTestId('scope-import-preview')).toBeInViewport()
      await shot(`create-preview-${locale === 'en' ? 'en' : 'zh'}`, 'scope-import-preview')
      await page.getByTestId('scope-import-confirm').click()
      await expect(page.getByTestId('scope-import-added')).toBeVisible()
      await shot(`create-added-${locale === 'en' ? 'en' : 'zh'}`, 'create-project-advanced')
      await page.getByTestId('create-project-close').click()
    }
  })
})
