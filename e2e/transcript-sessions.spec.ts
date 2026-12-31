import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, resizeMainWindow } from './helpers'

// #15: switching between AI sessions in the AI reading, and its target and
// Verified filters, in the built app. Synthetic rows posted to the local
// ingest API: two Claude Code sessions, one with a call a shell producer
// recorded (its command_start and command_end, one run). No real agent runs.

const SHOTS = process.env.REDLOG_SCREENSHOT_DIR
const S1 = '1d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'
const S2 = '2d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'

const shownPanel = (page: Page) => page.locator('[data-testid="ai-session-panel"]:not([hidden])')
async function pickSession(page: Page, id: string): Promise<void> {
  await page.getByRole('button', { name: /^(Source session|來源 Session):/ }).click()
  await page.getByRole('option').filter({ hasText: id }).click()
}

test('AI sessions switch from the keyboard, keep their place, and filter by target and Verified', async () => {
  test.setTimeout(180_000)
  const { app, page, tmpHome } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  try {
    await page.evaluate(() => { localStorage.setItem('redlog-locale', 'en'); localStorage.setItem('redlog.transcript.order', 'newest') })
    await openTestProject(page, 'transcript-sessions')
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
    const post = async (agentType: string, data: Record<string, unknown>): Promise<void> => {
      const r = await fetch(`${base}/api/events`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: agentType, data }) })
      expect(r.ok).toBe(true)
    }
    const ai = (session: string, data: Record<string, unknown>) => post('agent', { agent: 'claude-code', session_id: session, ...data })
    // Session 1: two turns of curl calls at two hosts, and one verified call.
    for (const turn of ['first', 'second']) {
      await ai(S1, { subtype: 'user_message', full: `${turn} sweep` })
      for (let i = 0; i < 12; i++) {
        const host = i % 2 ? 'evil.example.net' : '10.0.0.5'
        await ai(S1, { subtype: 'tool_call', tool_name: 'Bash', tool_use_id: `toolu_${turn}_${i}`, tool_input: { command: `curl -s http://${host}/${turn}/${i}` } })
        await ai(S1, { subtype: 'tool_result', tool_use_id: `toolu_${turn}_${i}`, output: `ok ${i}` })
      }
    }
    await ai(S1, { subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'toolu_v', tool_input: { command: 'redlog-run curl -s http://10.0.0.5/verified' } })
    const cause = { agent: 'claude-code', session_id: S1, tool_use_id: 'toolu_v' }
    await post('shell', { subtype: 'command_start', command: 'curl -s http://10.0.0.5/verified', command_id: 'run-v', captured_by: 'redlog-run', agent_cause: cause })
    await post('shell', { subtype: 'command_end', command: 'curl -s http://10.0.0.5/verified', command_id: 'run-v', exit_code: 0, stdout: 'ok', captured_by: 'redlog-run', agent_cause: cause })
    await ai(S1, { subtype: 'tool_result', tool_use_id: 'toolu_v', output: 'ok' })
    // Session 2: a short conversation.
    await ai(S2, { subtype: 'user_message', full: 'summarise the sweep' })
    await ai(S2, { subtype: 'assistant_message', full: 'Two hosts answered.' })

    await resizeMainWindow(app, 1600, 1000)
    await openView(page, 'search')
    await page.locator('#reading-tab-ai').click()
    // No session opened yet: no session tabs.
    await expect(page.getByTestId('ai-session-tabs')).toHaveCount(0)

    await pickSession(page, S1)
    await expect(page.getByTestId('ai-session-tabs').getByRole('tab')).toHaveCount(2)
    const s1 = shownPanel(page)
    await expect(s1.getByText('second sweep')).toBeVisible()
    // Loaded with its own query: none of session 2's rows. The tab used to load
    // every session's rows first and reload 300 ms later, and the reload threw
    // away the place taken below (scrollTop 0, expected 300).
    await expect(s1.getByText('summarise the sweep')).toHaveCount(0)
    await expect(s1.getByText('Two hosts answered.')).toHaveCount(0)
    // Its place: the older turn folded, and the list scrolled.
    const older = s1.getByTestId('transcript-turn').filter({ hasText: 'first sweep' }).getByTestId('transcript-turn-toggle')
    await older.click()
    await expect(older).toHaveAttribute('aria-expanded', 'false')
    const body = s1.getByTestId('transcript-body')
    await body.evaluate((el) => { el.scrollTop = 300; el.dispatchEvent(new Event('scroll')) })
    const s1Key = await s1.getAttribute('data-session')

    await pickSession(page, S2)
    await expect(page.getByTestId('ai-session-tabs').getByRole('tab')).toHaveCount(3)
    await expect(shownPanel(page).getByText('Two hosts answered.')).toBeVisible()

    // Back to session 1 from the keyboard: the tab row answers the arrow keys.
    const tab2 = page.getByTestId('ai-session-tabs').getByRole('tab', { selected: true })
    await tab2.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(shownPanel(page)).toHaveAttribute('data-session', s1Key!)
    await expect(page.getByTestId('ai-session-tabs').getByRole('tab', { selected: true })).toBeFocused()
    await expect(older).toHaveAttribute('aria-expanded', 'false')
    expect(await body.evaluate((el) => el.scrollTop)).toBe(300)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'sessions-tabs-en-1600.png') })

    // Filters: by target, then Verified only. The verified call shows one line for its run.
    const target = s1.getByTestId('transcript-target-filter')
    await expect(target.locator('option')).toHaveCount(3)
    await older.click()
    await target.selectOption('evil.example.net')
    await expect(s1.locator('[data-block-id]').filter({ hasText: '10.0.0.5' })).toHaveCount(0)
    await expect(s1.locator('[data-block-id]').filter({ hasText: 'evil.example.net' })).toHaveCount(12)
    await expect(s1.getByTestId('transcript-filter-local')).toBeVisible()
    await target.selectOption('')
    await s1.getByTestId('transcript-verified-only').click()
    await expect(s1.locator('[data-block-id]')).toHaveCount(1)
    const evidence = s1.getByTestId('transcript-evidence')
    await expect(evidence.getByRole('listitem')).toHaveCount(1)
    if (SHOTS) {
      for (const locale of ['en', 'zh-TW'] as const) {
        if (locale === 'zh-TW') {
          await page.evaluate(() => localStorage.setItem('redlog-locale', 'zh-TW'))
          await page.reload()
          await openView(page, 'search')
          await page.locator('#reading-tab-ai').click()
          await pickSession(page, S2)
          await pickSession(page, S1)
          await shownPanel(page).getByTestId('transcript-verified-only').click()
          await expect(shownPanel(page).locator('[data-block-id]')).toHaveCount(1)
        }
        for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
          await resizeMainWindow(app, w, h)
          // Focus drawn by the keyboard: on the session tab row.
          await page.getByTestId('ai-session-tabs').getByRole('tab', { selected: true }).focus()
          await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
          await page.screenshot({ path: join(SHOTS, `sessions-filters-${locale}-${w}.png`) })
        }
      }
      // The empty state the filters leave, with its way back.
      await resizeMainWindow(app, 1600, 1000)
      const panel = shownPanel(page)
      await panel.getByTestId('transcript-target-filter').selectOption('evil.example.net')
      await expect(panel.getByTestId('transcript-empty-filtered')).toBeVisible()
      await page.screenshot({ path: join(SHOTS, 'sessions-filters-empty-zh-TW-1600.png') })
    }
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
  }
})
