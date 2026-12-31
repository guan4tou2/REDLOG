import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { launchWithTempHome, openTestProject, openView, openSettingsPage, closeSettings, installOfficialAgentOnPlugins, answerPendingInDialog, openExportDetails } from './helpers'

// Spec 080 end to end: a real Claude Code-shaped transcript read by the
// production tailer, previewed masked in the export dialog, approved in main's
// own dialog, exported in a bundle and accepted by tools/redlog-verify.py.
// The transcript is a fixture file; no agent runs. The native confirmation is
// replaced in main by a stand-in that records what it was asked and answers.

const DENY = 'E2E_DENY_SENTINEL_7731'
const VERIFIER = join(__dirname, '..', 'tools', 'redlog-verify.py')

type Asked = { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number }

async function answerConfirmation(app: ElectronApplication, response: number): Promise<void> {
  await app.evaluate(({ dialog }, r) => {
    const state = globalThis as unknown as { asked: unknown[] }
    state.asked = []
    dialog.showMessageBox = (async (_win: unknown, options: unknown) => { state.asked.push(options); return { response: r, checkboxChecked: false } }) as typeof dialog.showMessageBox
  }, response)
}
const asked = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { asked: Asked[] }).asked)

test.describe.serial('AI transcripts in a bundle by approval', () => {
  let app: ElectronApplication
  let page: Page
  let projectPath = ''
  let session = ''

  test.beforeAll(async () => {
    test.setTimeout(120_000)
    const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
    app = launched.app
    page = launched.page
    const tmpHome = launched.tmpHome
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()
    const work = join(tmpHome, 'client-work')
    const root = join(tmpHome, '.claude', 'projects', 'fixture')
    mkdirSync(work, { recursive: true }); mkdirSync(root, { recursive: true })
    const source = join(root, 'client.jsonl')
    const line = (v: unknown) => JSON.stringify(v) + '\n'
    const message = (role: 'user' | 'assistant', text: string) => line({ type: role, uuid: randomUUID(), message: { role, content: [{ type: 'text', text }] } })
    writeFileSync(source, line({ type: 'user', uuid: randomUUID(), cwd: work, message: { role: 'user', content: [] } }))
    await openTestProject(page, 'AI-transcripts-export')
    projectPath = await page.evaluate(async () => {
      const active = await window.redlog.project.active()
      return (await window.redlog.project.list()).find(p => p.id === active?.id)!.path
    })
    await page.evaluate(async (deny) => {
      const cfg = (await window.redlog.config.get())!
      cfg.redaction = { ...cfg.redaction, denylist: [deny] }
      await window.redlog.config.save(cfg)
    }, DENY)
    await openView(page, 'settings'); await openSettingsPage(page, 'agents')
    await installOfficialAgentOnPlugins(page, 'claude-code')
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog
    }, work)
    await page.getByTestId('agent-add-path-claude-code').click()
    await page.getByTestId('agent-enabled-claude-code').check()
    const rows = () => page.evaluate(() => window.redlog.events.query({ agentType: 'agent', limit: 1000 }))
    await expect.poll(async () => (await rows()).some(e => e.data.subtype === 'transcript_capture_started'), { timeout: 15_000 }).toBe(true)
    appendFileSync(source, message('user', `use the key ${DENY} please`) + message('assistant', 'AI_REPLY_SENTINEL'))
    // The tailer writes the chained snapshot row once the session is idle (15 s).
    await expect.poll(async () => (await rows()).some(e => e.data.subtype === 'transcript_snapshot'), { timeout: 45_000 }).toBe(true)
    session = String((await rows()).find(e => e.data.subtype === 'transcript_snapshot')!.data.session_id)
    // The cases below start from the title bar's Export, which the Settings
    // sheet covers (UI v2 §3.3f).
    await closeSettings(page)
  })

  // A failed assertion followed by a close that does not return reads as a
  // bare timeout (CLAUDE.md, e2e); print the assertion first.
  test.afterEach(async ({}, info) => {
    if (info.status !== info.expectedStatus) console.log(`[DBG] ${(info.error?.message ?? '').split('\n').slice(0, 5).join(' | ')}`)
  })
  test.afterAll(async () => { if (app) await app.close() })

  test('is closed by default; a cancelled confirmation approves nothing', async () => {
    await page.getByLabel('Export', { exact: true }).click()
    await expect(page.getByTestId('export-format-bundle')).toHaveAttribute('aria-pressed', 'true')
    await answerPendingInDialog(page)
    await openExportDetails(page)
    const toggle = page.getByTestId('export-transcripts-toggle')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    const row = page.getByTestId('export-transcript-session').filter({ hasText: session })
    await expect(row).toHaveAttribute('data-status', 'available')
    const box = row.getByRole('checkbox')
    await expect(box).not.toBeChecked()
    await expect(page.getByTestId('export-transcripts-approve')).toBeDisabled()
    await box.check()
    await answerConfirmation(app, 0)
    await page.getByTestId('export-transcripts-approve').click()
    await expect.poll(async () => (await asked(app)).length).toBe(1)
    await expect(page.getByTestId('export-transcripts-approve')).toBeEnabled()
    await expect(page.getByTestId('export-transcripts-approved')).toHaveCount(0)
    expect(await page.evaluate(() => window.redlog.events.query({ agentType: 'system', limit: 1000 })
      .then(rows => rows.filter(r => r.data.subtype === 'raw_transcripts_approved').length))).toBe(0)
    await page.keyboard.press('Escape')
  })

  test('previews the masked text, approves it in main, and exports exactly that', async () => {
    test.setTimeout(60_000)
    await page.getByLabel('Export', { exact: true }).click()
    await answerPendingInDialog(page)
    await openExportDetails(page)
    await page.getByTestId('export-transcripts-toggle').click()
    const row = page.getByTestId('export-transcript-session').filter({ hasText: session })
    await expect(row).toContainText('Masking replaced denylist 1')
    await row.getByTestId('export-transcript-show').click()
    const content = row.getByTestId('export-transcript-content')
    await expect(content).toContainText('[REDACTED:denylist]')
    await expect(content).not.toContainText(DENY)
    const shown = await content.textContent()
    // Keyboard: tick, then reach the approve button.
    await row.getByRole('checkbox').focus()
    await page.keyboard.press('Space')
    await answerConfirmation(app, 1)
    const approve = page.getByTestId('export-transcripts-approve')
    await approve.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('export-transcripts-approved')).toContainText('1 session(s) go out with this export')
    await expect(page.getByTestId('export-transcripts-withdraw')).toBeFocused()
    const [options] = await asked(app)
    expect(options.defaultId).toBe(0)
    expect(options.cancelId).toBe(0)
    expect(options.buttons).toEqual(['Cancel', 'Include 1'])
    expect(options.detail).toContain(`claude-code ${session}`)
    expect(options.detail).toContain('masking replaced denylist 1')
    await page.getByTestId('export-confirm').click()
    await expect(page.getByTestId('export-completed')).toBeVisible({ timeout: 30_000 })
    const bundle = (await page.getByTestId('export-completed').locator('code').textContent())!.trim()
    await page.getByRole('button', { name: 'Close', exact: true }).last().click()
    const file = readdirSync(join(bundle, 'agent-transcripts')).find(p => p.includes(session))!
    const bytes = readFileSync(join(bundle, 'agent-transcripts', file), 'utf8')
    expect(bytes).toBe(shown)
    expect(bytes).not.toContain(DENY)
    const manifest = JSON.parse(readFileSync(join(bundle, 'manifest.json'), 'utf8'))
    expect(manifest.rawAgentTranscripts.files.map((f: { sessionId: string }) => f.sessionId)).toEqual([session])
    // The project's own copy is untouched.
    const sidecar = readdirSync(join(projectPath, 'agent-transcripts')).find(p => p.includes(session))!
    expect(readFileSync(join(projectPath, 'agent-transcripts', sidecar), 'utf8')).toContain(DENY)
    const python = ['python3', 'python'].find(bin => spawnSync(bin, ['--version']).status === 0)
    test.skip(!python || !existsSync(VERIFIER), 'no Python to run the standalone verifier')
    const verdict = spawnSync(python!, ['-I', VERIFIER, bundle], { encoding: 'utf8' })
    expect([0, 3], verdict.stdout + verdict.stderr).toContain(verdict.status)
    expect(verdict.stdout).toContain('AI transcripts   : 1 AI transcript file(s) included by the operator\'s approval')
  })
})
