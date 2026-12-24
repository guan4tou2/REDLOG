import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, resizeMainWindow } from './helpers'

// #15: a subagent sits under the tool call that started it when its rows say
// which call that was, and falls back to its session when they do not.
// Synthetic rows, in the shape the Claude Code tailer stores, posted to the
// local ingest API; no real agent runs.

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

test('a subagent nests under its spawning tool call, and an unlinked one under its session', async () => {
  test.setTimeout(180_000)
  try {
    await openTestProject(page, 'transcript-subagents')
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
    const post = async (data: Record<string, unknown>): Promise<void> => {
      const r = await fetch(`${base}/api/events`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: 'agent', data: { agent: 'claude-code', session_id: 'main-session', ...data } }) })
      expect(r.ok).toBe(true)
    }
    const linked = { session_id: 'agent-a1', is_sidechain: true, agent_id: 'a1', parent_session_id: 'main-session' }
    const unlinked = { session_id: 'agent-b2', is_sidechain: true, agent_id: 'b2', parent_session_id: 'main-session' }
    await post({ subtype: 'user_message', full: 'review the login form on 10.0.0.5' })
    await post({ subtype: 'tool_call', tool_name: 'Agent', tool_use_id: 'tu-spawn-1', tool_input: { description: 'Check the login form', prompt: 'look at the login form' } })
    await post({ subtype: 'tool_result', tool_use_id: 'tu-spawn-1', output: 'Async agent launched.', spawned_agent_id: 'a1' })
    // The first row predates the meta file: no parent_tool_use_id yet.
    await post({ subtype: 'user_message', ...linked, full: 'look at the login form' })
    await post({ subtype: 'tool_call', ...linked, parent_tool_use_id: 'tu-spawn-1', tool_name: 'Bash', tool_use_id: 'tu-a1', tool_input: { command: 'curl -s http://10.0.0.5/login' } })
    await post({ subtype: 'tool_result', ...linked, parent_tool_use_id: 'tu-spawn-1', tool_use_id: 'tu-a1', output: '<form action="/login">' })
    await post({ subtype: 'assistant_message', ...linked, parent_tool_use_id: 'tu-spawn-1', full: 'The form has no CSRF token.' })
    await post({ subtype: 'tool_call', tool_name: 'Agent', tool_use_id: 'tu-spawn-2', tool_input: { description: 'Check the headers', prompt: 'read the response headers' } })
    await post({ subtype: 'tool_result', tool_use_id: 'tu-spawn-2', output: 'Async agent launched.' })
    await post({ subtype: 'user_message', ...unlinked, full: 'read the response headers' })
    await post({ subtype: 'assistant_message', ...unlinked, full: 'No HSTS header.' })
    await post({ subtype: 'assistant_message', full: 'Two findings: no CSRF token, no HSTS.' })

    for (const [locale, w, h, name] of [['zh-TW', 1500, 1000, 'desktop'], ['en', 760, 900, 'narrow']] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await resizeMainWindow(app, w, h)
      await openView(page, 'search')
      await page.locator('#reading-tab-ai').click()
      const panel = page.locator('#reading-panel-ai')
      await expect(panel).toContainText('Two findings')

      const spawned = panel.locator('[data-testid="transcript-spawned"][data-tool-use-id="tu-spawn-1"]')
      await expect(spawned.locator('[data-testid="transcript-session"][data-session-id="agent-a1"]')).toContainText('The form has no CSRF token.')
      // Both the row without the link and the rows with it are in the group.
      await expect(spawned).toContainText('look at the login form')
      await expect(panel.getByTestId('transcript-spawned')).toHaveCount(1)
      const main = panel.locator('[data-testid="transcript-session"][data-session-id="main-session"]')
      await expect(main.locator('[data-testid="transcript-session"][data-session-id="agent-b2"]')).toContainText('No HSTS header.')
      await page.screenshot({ path: test.info().outputPath(`transcript-subagent-nested-${name}.png`) })

      await panel.getByTestId('transcript-mode-commands').click()
      await expect(spawned).toContainText('curl -s http://10.0.0.5/login')
      await page.screenshot({ path: test.info().outputPath(`transcript-subagent-commands-${name}.png`) })
      await panel.getByTestId('transcript-mode-conversation').click()
    }
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  }
})
