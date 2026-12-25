import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { answerPendingInDialog, launchWithTempHome, openTestProject, openView, resizeMainWindow } from './helpers'

// C3.3a in the built app: one AI session to Markdown from the transcript, in
// the reading on screen, through the export dialog's preview and approval.
// Synthetic rows posted to the local ingest API; no real agent runs. A canary
// in the project's denylist sits in the prompt and the tool call.

const SHOTS = process.env.REDLOG_SCREENSHOT_DIR
const S1 = '3d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'
const S2 = '4d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'
const CANARY = 'cnry-md-e2e-0001'

const shownPanel = (page: Page) => page.locator('#reading-panel-ai [data-testid="ai-session-panel"]:not([hidden])')
async function pickSession(page: Page, id: string): Promise<void> {
  await page.getByRole('button', { name: /^(Source session|來源 Session):/ }).click()
  await page.getByRole('option').filter({ hasText: id }).click()
}

test('exports the AI session on screen as Markdown, in its reading, masked as the preview shows', async () => {
  test.setTimeout(180_000)
  const { app, page, tmpHome } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  try {
    await page.evaluate(() => { localStorage.setItem('redlog-locale', 'en') })
    await openTestProject(page, 'session-markdown')
    await page.evaluate(async (canary) => {
      const config = await window.redlog.config.get() as { redaction: Record<string, unknown> }
      await window.redlog.config.save({ ...config, redaction: { ...config.redaction, denylist: [canary] } })
    }, CANARY)
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
    const ai = async (session: string, data: Record<string, unknown>): Promise<void> => {
      const r = await fetch(`${base}/api/events`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: 'agent', data: { agent: 'claude-code', session_id: session, ...data } }) })
      expect(r.ok).toBe(true)
    }
    await ai(S1, { subtype: 'user_message', full: `scan with key ${CANARY}` })
    await ai(S1, { subtype: 'thinking', full: 'think about ports' })
    await ai(S1, { subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'toolu_md1', tool_input: { command: `nmap -sV 10.0.0.5 --script-args key=${CANARY}` } })
    await ai(S1, { subtype: 'tool_result', tool_use_id: 'toolu_md1', output: '22/tcp open ssh' })
    await ai(S1, { subtype: 'assistant_message', full: 'SSH is open.' })
    await ai(S2, { subtype: 'user_message', full: 'other session words' })

    await resizeMainWindow(app, 1600, 1000)
    await openView(page, 'search')
    await page.locator('#reading-tab-ai').click()
    // No session opened: there is nothing to export as one session.
    await expect(page.getByTestId('session-markdown-export')).toHaveCount(0)
    await pickSession(page, S1)
    const panel = shownPanel(page)
    await panel.getByTestId('transcript-mode-commands').click()
    await expect(panel.getByTestId('transcript-mode-commands')).toHaveAttribute('aria-pressed', 'true')
    const button = panel.getByTestId('session-markdown-export')
    await button.focus()
    await page.keyboard.press('Enter')

    // The same dialog, on Markdown, for this session only.
    await expect(page.getByLabel('Other formats', { exact: true })).toHaveValue('markdown')
    await expect(page.getByLabel('Export range', { exact: true })).toBeDisabled()
    await expect(page.getByText('This AI session as Markdown, in the reading on screen.', { exact: false })).toBeVisible()
    await answerPendingInDialog(page)
    await expect(page.getByTestId('export-confirm')).toBeEnabled()
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'session-md-dialog-en-1600.png') })
    await page.getByTestId('export-confirm').click()
    await expect(page.getByTestId('export-completed-counts')).toBeVisible()
    const delivery = await page.evaluate(async () => {
      const result = await window.redlog.data.recentExport()
      if (!result.ok || !result.delivery) throw new Error('completed result missing')
      return result.delivery
    })
    expect(delivery.format).toBe('markdown')
    expect(delivery.artifactPath.endsWith('.md')).toBe(true)
    const text = readFileSync(delivery.artifactPath, 'utf8')
    expect(text).toContain('Reading: Commands only.')
    expect(text).toContain('### Tool call: `Bash`')
    expect(text).toContain('22/tcp open ssh')
    expect(text).not.toContain(CANARY)
    expect(text).toContain('[REDACTED:denylist]')
    expect(text).not.toContain('## User')
    expect(text).not.toContain('think about ports')
    expect(text).not.toContain('other session words')
    await page.getByRole('button', { name: 'Close', exact: true }).last().click()

    if (SHOTS) {
      for (const locale of ['en', 'zh-TW'] as const) {
        if (locale === 'zh-TW') {
          await page.evaluate(() => localStorage.setItem('redlog-locale', 'zh-TW'))
          await page.reload()
          await openView(page, 'search')
          await page.locator('#reading-tab-ai').click()
          await pickSession(page, S1)
        }
        for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
          await resizeMainWindow(app, w, h)
          const b = shownPanel(page).getByTestId('session-markdown-export')
          await b.focus()
          await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
          await page.screenshot({ path: join(SHOTS, `session-md-button-${locale}-${w}.png`) })
          await page.keyboard.press('Enter')
          await expect(page.getByLabel(/^(Other formats|其他格式)$/)).toHaveValue('markdown')
          await expect(page.getByTestId('export-confirm')).toBeVisible({ timeout: 30_000 })
          await page.screenshot({ path: join(SHOTS, `session-md-dialog-${locale}-${w}.png`) })
          await page.keyboard.press('Escape')
        }
      }
    }
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
  }
})
