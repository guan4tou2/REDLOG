import { test, expect } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchWithTempHome, openTestProject, openView, openSettingsPage, installOfficialAgentOnPlugins } from './helpers'

// #15: the Claude Code cause bridge, turned on and off from the Claude Code
// row in the built app, against a temporary home. What it writes is read back
// from Claude Code's settings file, and the installed hook is run the way
// Claude Code runs it, so the path the row wrote is the path that works.

const SHOTS = process.env.REDLOG_SCREENSHOT_DIR

test.skip(process.platform === 'win32', 'The cause bridge is not offered on Windows')

test('the cause bridge adds and removes its hooks in Claude Code\'s settings, and keeps the operator\'s', async () => {
  test.setTimeout(90_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  try {
    const settingsFile = join(tmpHome, '.claude', 'settings.json')
    mkdirSync(join(tmpHome, '.claude'), { recursive: true })
    const operator = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/opt/guard.sh' }] }] } }
    writeFileSync(settingsFile, JSON.stringify(operator))
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      if (locale === 'en') {
        await openTestProject(page, 'cause-bridge')
        await openView(page, 'settings')
        await installOfficialAgentOnPlugins(page, 'claude-code')
      } else {
        await openView(page, 'settings'); await openSettingsPage(page, 'agents')
      }
      const row = page.getByTestId('agent-cause-bridge')
      const toggle = page.getByTestId('agent-cause-bridge-toggle')
      await expect(row).toHaveAttribute('data-state', locale === 'en' ? 'off' : 'on')
      if (locale === 'en') {
        await expect(toggle).not.toBeChecked()
        // Keyboard: the box is reached and ticked without a pointer.
        await toggle.focus()
        await page.keyboard.press('Space')
        await expect(row).toHaveAttribute('data-state', 'on')
      }
      await expect(toggle).toBeChecked()
      if (SHOTS) {
        await row.scrollIntoViewIfNeeded()
        for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
          await page.setViewportSize({ width: w, height: h })
          await toggle.focus()
          await page.screenshot({ path: join(SHOTS, `cause-bridge-on-${locale}-${w}.png`) })
        }
        await page.setViewportSize({ width: 1600, height: 1000 })
      }
    }

    const written = JSON.parse(readFileSync(settingsFile, 'utf-8'))
    expect(written.hooks.PreToolUse[0]).toEqual(operator.hooks.PreToolUse[0])
    const script = join(tmpHome, '.redlog', 'agent-cause', 'redlog-agent-cause.sh')
    expect(written.hooks.PreToolUse[1].hooks[0].command).toBe(`sh '${script}' pre`)
    expect(Object.keys(written.hooks).sort()).toEqual(['PermissionDenied', 'PostToolUse', 'PostToolUseFailure', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop'])
    expect(existsSync(join(tmpHome, '.redlog', 'agent-cause', 'redlog-agent-cause-env.sh'))).toBe(true)

    // Run the command the row wrote, as Claude Code would.
    const session = '0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'
    const ran = spawnSync('sh', ['-c', written.hooks.PreToolUse[1].hooks[0].command], {
      input: `{"session_id":"${session}","tool_name":"Bash","tool_input":{"command":"id"},"tool_use_id":"toolu_e2e"}`,
      env: { PATH: process.env.PATH ?? '', HOME: tmpHome }, encoding: 'utf-8'
    })
    expect({ status: ran.status, stdout: ran.stdout, stderr: ran.stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
    expect(existsSync(join(tmpHome, '.redlog', 'agent-causes', session, 'pending.toolu_e2e'))).toBe(true)

    await page.getByTestId('agent-cause-bridge-toggle').click()
    await expect(page.getByTestId('agent-cause-bridge')).toHaveAttribute('data-state', 'off')
    expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))).toEqual(operator)

    if (SHOTS) {
      // The error state: a settings file that is not JSON is left alone and named.
      writeFileSync(settingsFile, '{ not json')
      for (const locale of ['en', 'zh-TW'] as const) {
        await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
        await page.reload()
        await openView(page, 'settings'); await openSettingsPage(page, 'agents')
        const row = page.getByTestId('agent-cause-bridge')
        await expect(row.getByRole('alert')).toBeVisible()
        await row.scrollIntoViewIfNeeded()
        for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
          await page.setViewportSize({ width: w, height: h })
          await page.screenshot({ path: join(SHOTS, `cause-bridge-error-${locale}-${w}.png`) })
        }
      }
      expect(readFileSync(settingsFile, 'utf-8')).toBe('{ not json')
    }
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
  }
})
