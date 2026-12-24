import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, resizeMainWindow } from './helpers'

// #15: the AI reading's view switch, remembered across a reload, and its turn,
// session and subagent groups. Synthetic rows posted to the local ingest API;
// no real agent runs.

let app: ElectronApplication
let page: Page
let tmpHome: string

test.beforeAll(async () => {
  test.setTimeout(60_000)
  const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  app = launched.app
  page = launched.page
  tmpHome = launched.tmpHome
})

test.afterAll(async () => { if (app) await app.close() })

async function openAiReading(): Promise<void> {
  await openView(page, 'search')
  await page.locator('#reading-tab-ai').click()
  await expect(page.locator('#reading-panel-ai')).toContainText('the scan found SSH')
}

test('reading modes switch, persist across a reload, and group turns, sessions and subagents', async () => {
  test.setTimeout(180_000)
  try {
    await openTestProject(page, 'transcript-modes')
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
    const post = async (data: Record<string, unknown>): Promise<void> => {
      const r = await fetch(`${base}/api/events`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: 'agent', data: { agent: 'claude-code', session_id: 'alpha-session', ...data } }) })
      expect(r.ok).toBe(true)
    }
    await post({ subtype: 'user_message', full: 'enumerate 10.0.0.5' })
    await post({ subtype: 'thinking', full: 'REASONING_TEXT about which scan to run first' })
    await post({ subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'tu-1', tool_input: { command: 'nmap -sV 10.0.0.5', description: 'Service scan' } })
    await post({ subtype: 'tool_result', tool_use_id: 'tu-1', output: '22/tcp open ssh OpenSSH 8.9' })
    await post({ subtype: 'tool_call', tool_name: 'Task', tool_use_id: 'tu-2', tool_input: { description: 'Check the SSH banner', prompt: 'read the SSH banner on 10.0.0.5' } })
    await post({ subtype: 'user_message', is_sidechain: true, full: 'read the SSH banner on 10.0.0.5' })
    await post({ subtype: 'tool_call', is_sidechain: true, tool_name: 'Bash', tool_use_id: 'tu-s1', tool_input: { command: 'nc -w 2 10.0.0.5 22' } })
    await post({ subtype: 'tool_result', is_sidechain: true, tool_use_id: 'tu-s1', output: 'SSH-2.0-OpenSSH_8.9p1' })
    await post({ subtype: 'assistant_message', is_sidechain: true, full: 'The banner is OpenSSH 8.9p1.' })
    await post({ subtype: 'tool_result', tool_use_id: 'tu-2', output: 'The banner is OpenSSH 8.9p1.' })
    await post({ subtype: 'assistant_message', full: 'the scan found SSH on 22.' })
    await post({ subtype: 'user_message', session_id: 'beta-session', full: 'list the web roots' })
    await post({ subtype: 'tool_call', session_id: 'beta-session', tool_name: 'Read', tool_use_id: 'tu-b1', tool_input: { file_path: '/etc/nginx/sites-enabled/default' } })
    await post({ subtype: 'tool_result', session_id: 'beta-session', tool_use_id: 'tu-b1', output: 'root /var/www/html;' })
    await post({ subtype: 'assistant_message', session_id: 'beta-session', full: 'One web root: /var/www/html.' })

    await resizeMainWindow(app, 1500, 1000)
    await openAiReading()
    const panel = page.locator('#reading-panel-ai')
    const mode = (m: string) => panel.getByTestId(`transcript-mode-${m}`)

    // Default: thinking hidden, turns and sessions grouped, the subagent inside its session.
    await expect(mode('conversation')).toHaveAttribute('aria-pressed', 'true')
    await expect(panel).not.toContainText('REASONING_TEXT')
    await expect(panel.getByTestId('transcript-turn')).toHaveCount(3)
    const alpha = panel.locator('[data-testid="transcript-session"][data-session-id="alpha-session"]:not([data-subagent])')
    await expect(alpha.locator('[data-testid="transcript-session"][data-subagent="true"]')).toContainText('The banner is OpenSSH 8.9p1.')
    await expect(panel.locator('[data-testid="transcript-session"][data-session-id="beta-session"]')).toContainText('list the web roots')
    await page.screenshot({ path: test.info().outputPath('transcript-mode-conversation-desktop.png') })

    // Folding a turn hides all of it and leaves its prompt line.
    const betaTurn = panel.locator('[data-testid="transcript-session"][data-session-id="beta-session"] [data-testid="transcript-turn"]')
    await betaTurn.getByTestId('transcript-turn-toggle').click()
    await expect(betaTurn.getByTestId('transcript-turn-toggle')).toHaveAttribute('aria-expanded', 'false')
    await expect(betaTurn).not.toContainText('root /var/www/html;')
    await expect(betaTurn).toContainText('list the web roots')
    await page.screenshot({ path: test.info().outputPath('transcript-turn-folded-desktop.png') })
    await betaTurn.getByTestId('transcript-turn-toggle').click()

    await mode('commands').click()
    await expect(panel).toContainText('$ nmap -sV 10.0.0.5')
    await expect(panel).toContainText('22/tcp open ssh OpenSSH 8.9')
    await expect(panel).not.toContainText('enumerate 10.0.0.5')
    await expect(panel).not.toContainText('the scan found SSH on 22.')
    await expect(panel.getByTestId('transcript-turn')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('transcript-mode-commands-desktop.png') })

    await mode('full').click()
    await expect(panel.locator('[data-turn="thinking"]')).toHaveCount(1)
    await expect(panel).toContainText('the scan found SSH on 22.')
    await page.screenshot({ path: test.info().outputPath('transcript-mode-full-desktop.png') })

    // Remembered for this project across a reload.
    await mode('commands').click()
    await page.reload()
    await openView(page, 'search')
    await page.locator('#reading-tab-ai').click()
    await expect(page.locator('#reading-panel-ai').getByTestId('transcript-mode-commands')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#reading-panel-ai')).toContainText('$ nmap -sV 10.0.0.5')

    await resizeMainWindow(app, 760, 900)
    const narrow = page.locator('#reading-panel-ai')
    for (const m of ['commands', 'conversation', 'full']) {
      await narrow.getByTestId(`transcript-mode-${m}`).click()
      await expect(narrow.getByTestId(`transcript-mode-${m}`)).toHaveAttribute('aria-pressed', 'true')
      await page.screenshot({ path: test.info().outputPath(`transcript-mode-${m}-narrow.png`) })
    }
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  }
})
