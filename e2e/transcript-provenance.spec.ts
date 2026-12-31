import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, resizeMainWindow, chooseFeedView } from './helpers'

// #15: Operator / Verified / Reported only in the built app. Synthetic rows
// posted to the local ingest API: an AI Bash call whose command a shell
// producer recorded with that call's `agent_cause`, an AI call nothing names,
// and an operator command. No real agent runs here.

const SHOTS = process.env.REDLOG_SCREENSHOT_DIR
const S = '0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'

test('the transcript says who ran a command and whether RedLog captured it', async () => {
  test.setTimeout(120_000)
  const { app, page, tmpHome } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'transcript-provenance')
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
    const post = async (agentType: string, data: Record<string, unknown>): Promise<void> => {
      const r = await fetch(`${base}/api/events`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: agentType, data }) })
      expect(r.ok).toBe(true)
    }
    const ai = (data: Record<string, unknown>) => post('agent', { agent: 'claude-code', session_id: S, ...data })
    await ai({ subtype: 'user_message', full: 'scan 10.0.0.5 and read the hosts file' })
    await ai({ subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'toolu_scan', tool_input: { command: 'redlog-run nmap -sV 10.0.0.5' } })
    await post('shell', { subtype: 'command_end', command: 'nmap -sV 10.0.0.5', command_id: 'cmd-scan', exit_code: 0, stdout: '22/tcp open ssh\n', captured_by: 'redlog-run', agent_cause: { agent: 'claude-code', session_id: S, tool_use_id: 'toolu_scan' } })
    await ai({ subtype: 'tool_result', tool_use_id: 'toolu_scan', output: '22/tcp open ssh' })
    await ai({ subtype: 'tool_call', tool_name: 'Read', tool_use_id: 'toolu_read', tool_input: { file_path: '/etc/hosts' } })
    await ai({ subtype: 'tool_result', tool_use_id: 'toolu_read', output: '127.0.0.1 localhost' })
    await ai({ subtype: 'assistant_message', full: 'SSH is open; the hosts file is the default.' })
    await post('shell', { subtype: 'command_end', command: 'whoami', command_id: 'cmd-op', exit_code: 0, stdout: 'operator\n' })

    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
        await resizeMainWindow(app, w, h)
        await openView(page, 'search')
        await page.locator('#reading-tab-ai').click()
        const panel = page.locator('#reading-panel-ai')
        const call = (id: string) => panel.locator('[data-block-id]').filter({ hasText: id })
        await expect(call('nmap -sV 10.0.0.5').getByTestId('transcript-provenance')).toHaveAttribute('data-provenance', 'verified')
        await expect(call('/etc/hosts').getByTestId('transcript-provenance')).toHaveAttribute('data-provenance', 'reported')
        await expect(call('nmap -sV 10.0.0.5').getByTestId('transcript-evidence')).toContainText('$ nmap -sV 10.0.0.5')
        if (SHOTS) await page.screenshot({ path: join(SHOTS, `provenance-ai-${locale}-${w}.png`) })

        // UI v2 §9.2: leave the AI chip to reach the presentation toggle.
        await page.locator('#reading-tab-ai').click()
        await chooseFeedView(page, 'io')
        const io = page.locator('#reading-panel-io')
        const shell = (text: string) => io.locator('[data-block-id]').filter({ hasText: text })
        await expect(shell('$ whoami').getByTestId('transcript-provenance')).toHaveAttribute('data-provenance', 'operator')
        await expect(shell('$ nmap -sV 10.0.0.5').getByTestId('transcript-provenance')).toHaveAttribute('data-provenance', 'verified')
        await expect(shell('$ nmap -sV 10.0.0.5').getByTestId('transcript-caused-by')).toContainText('toolu_scan')
        if (SHOTS) await page.screenshot({ path: join(SHOTS, `provenance-io-${locale}-${w}.png`) })
      }
    }

    // Keyboard: the evidence row's Timeline button is reached with Tab and opens the captured row.
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()
    await resizeMainWindow(app, 1600, 1000)
    await openView(page, 'search')
    await page.locator('#reading-tab-ai').click()
    const open = page.locator('#reading-panel-ai').getByTestId('transcript-evidence').getByRole('button', { name: 'Show on the Timeline' })
    // Land on it from the keyboard, so the focus ring is the one a Tab draws.
    await open.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(open).toBeFocused()
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'provenance-focus-en-1600.png') })
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-testid="view-root"]')).toHaveAttribute('data-view', 'timeline')
    await expect(page.getByTestId('timeline-detail-headline')).toContainText('nmap')
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
  }
})
