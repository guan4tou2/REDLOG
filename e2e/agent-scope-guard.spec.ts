import { test, expect, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { launchWithTempHome, openTestProject, openView, openSettingsPage, installOfficialAgentOnPlugins } from './helpers'

// #15: the opt-in scope guard, from the Claude Code row of the built app. The
// first test turns it on, strict and off against a temporary home, and runs
// the hook the row wrote against the app's own API and scope. The second, opt
// in like claude-code-producer.spec.ts, drives an installed Claude Code with a
// loopback model and checks that Claude Code itself blocks the call and hands
// the reason to the model. No real account, key or model is used.

const SHOTS = process.env.REDLOG_SCREENSHOT_DIR
const SCOPE = { targets: ['10.0.0.0/24'], excludeTargets: ['10.0.0.9'] }

test.skip(process.platform === 'win32', 'The scope guard is not offered on Windows')

async function openAgents(page: Page): Promise<void> {
  await openView(page, 'settings'); await openSettingsPage(page, 'agents')
}

const pre = (command: string, id: string): string => JSON.stringify({ session_id: 'sess-guard', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id })

test('the scope guard is off until ticked, blocks an out-of-scope call when on, and leaves the settings as they were when off', async () => {
  test.setTimeout(120_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  try {
    const settingsFile = join(tmpHome, '.claude', 'settings.json')
    mkdirSync(join(tmpHome, '.claude'), { recursive: true })
    const operator = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/opt/own-hook.sh' }] }] } }
    writeFileSync(settingsFile, JSON.stringify(operator))
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()
    await openTestProject(page, 'scope-guard', { scope: SCOPE })
    await openView(page, 'settings')
    await installOfficialAgentOnPlugins(page, 'claude-code')
    await openAgents(page)

    const row = page.getByTestId('agent-scope-guard')
    const box = page.getByTestId('agent-scope-guard-toggle')
    await expect(row).toHaveAttribute('data-mode', 'off')
    await expect(page.getByTestId('agent-scope-guard-strict')).toHaveCount(0)
    expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))).toEqual(operator)

    // Keyboard: ticked without a pointer.
    await box.focus()
    await page.keyboard.press('Space')
    await expect(row).toHaveAttribute('data-mode', 'open')
    const script = join(tmpHome, '.redlog', 'agent-cause', 'redlog-agent-guard.sh')
    let written = JSON.parse(readFileSync(settingsFile, 'utf-8'))
    expect(written.hooks.PreToolUse).toEqual([operator.hooks.PreToolUse[0], { matcher: 'Bash|WebFetch', hooks: [{ type: 'command', command: `bash '${script}' pre`, timeout: 5 }] }])

    // The hook the row wrote, as Claude Code runs it, against this app.
    const run = (command: string, input: string, home = tmpHome) => spawnSync('sh', ['-c', command], { input, env: { PATH: process.env.PATH ?? '', HOME: home }, encoding: 'utf-8' })
    const hookCommand: string = written.hooks.PreToolUse[1].hooks[0].command
    const denied = run(hookCommand, pre('curl -s http://10.0.0.9/admin', 'toolu_guard_1'))
    expect(denied.status).toBe(0)
    expect(JSON.parse(denied.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny' })
    expect(run(hookCommand, pre('curl -s http://10.0.0.5/', 'toolu_guard_2'))).toMatchObject({ status: 0, stdout: '' })
    await expect.poll(async () => (await page.evaluate(() => window.redlog.events.query({ agentType: 'system', limit: 200 })))
      .filter((e) => e.data.subtype === 'agent_call_blocked').map((e) => [e.data.target, e.data.tool_use_id])).toEqual([['10.0.0.9', 'toolu_guard_1']])

    // Strict: blocks when RedLog cannot answer; open lets the call run.
    const nowhere = join(tmpHome, 'nowhere'); mkdirSync(nowhere)
    expect(run(hookCommand, pre('curl -s http://10.0.0.9/', 'toolu_guard_3'), nowhere)).toMatchObject({ status: 0, stdout: '' })
    await page.getByTestId('agent-scope-guard-strict').click()
    await expect(row).toHaveAttribute('data-mode', 'strict')
    written = JSON.parse(readFileSync(settingsFile, 'utf-8'))
    const strictCommand: string = written.hooks.PreToolUse[1].hooks[0].command
    expect(strictCommand.startsWith(`bash '${script}' pre strict || `)).toBe(true)
    expect(JSON.parse(run(strictCommand, pre('ls', 'toolu_guard_4'), nowhere).stdout).hookSpecificOutput.permissionDecision).toBe('deny')

    if (SHOTS) {
      for (const locale of ['en', 'zh-TW'] as const) {
        await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
        await page.reload()
        await openAgents(page)
        await expect(page.getByTestId('agent-scope-guard')).toHaveAttribute('data-mode', 'strict')
        await page.getByTestId('agent-scope-guard').scrollIntoViewIfNeeded()
        for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
          await page.setViewportSize({ width: w, height: h })
          await page.getByTestId('agent-scope-guard-strict').focus()
          await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
          await page.screenshot({ path: join(SHOTS, `scope-guard-strict-${locale}-${w}.png`) })
        }
      }
      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
      await page.reload()
      await openAgents(page)
    }

    await page.getByTestId('agent-scope-guard-toggle').click()
    await expect(page.getByTestId('agent-scope-guard')).toHaveAttribute('data-mode', 'off')
    expect(JSON.parse(readFileSync(settingsFile, 'utf-8'))).toEqual(operator)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'scope-guard-off-en-1600.png') })
  } finally {
    await app.close()
  }
})

test('a real Claude Code blocks an out-of-scope Bash call and tells the model why', async () => {
  test.skip(!process.env.REDLOG_CLAUDE_BIN, 'Requires an explicitly selected installed Claude Code binary')
  test.setTimeout(120_000)
  const { app, page, tmpHome } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  const CALL = 'toolu_guard_real'
  let toolResult: unknown = null
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    if (!req.url?.includes('messages')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return }
    const result = body.messages?.flatMap((m: { content?: unknown }) => Array.isArray(m.content) ? m.content : []).find((c: { type?: string }) => c.type === 'tool_result')
    if (result) toolResult = result
    const content = result ? { type: 'text', text: 'GUARD_REPLY' }
      : { type: 'tool_use', id: CALL, name: 'Bash', input: { command: 'curl -s http://10.0.0.9/admin', description: 'RedLog guard acceptance' } }
    const message = { id: 'msg_guard', type: 'message', role: 'assistant', model: 'redlog-local-fixture', content: [content], stop_reason: result ? 'end_turn' : 'tool_use', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [event, data] of [
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: result ? { type: 'text', text: '' } : { ...content, input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: result ? { type: 'text_delta', text: content.text } : { type: 'input_json_delta', partial_json: JSON.stringify(content.input) } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: message.stop_reason }, usage: { output_tokens: 10 } }],
      ['message_stop', { type: 'message_stop' }]
    ]) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    res.end()
  })
  try {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const port = (server.address() as { port: number }).port
    const work = join(tmpHome, 'client-work'); mkdirSync(work)
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en')); await page.reload()
    await openTestProject(page, 'scope-guard-real', { scope: SCOPE })
    await openView(page, 'settings')
    await installOfficialAgentOnPlugins(page, 'claude-code')
    await openAgents(page)
    await page.getByTestId('agent-scope-guard-toggle').click()
    await expect(page.getByTestId('agent-scope-guard')).toHaveAttribute('data-mode', 'open')

    const env = { PATH: process.env.PATH!, SHELL: '/bin/zsh', TMPDIR: process.env.TMPDIR ?? tmpHome, HOME: tmpHome, USERPROFILE: tmpHome, CLAUDE_CONFIG_DIR: join(tmpHome, '.claude'), ANTHROPIC_API_KEY: 'redlog-local-fixture', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
    const child = spawn(process.env.REDLOG_CLAUDE_BIN!, ['-p', 'GUARD_PROMPT', '--session-id', randomUUID(), '--model', 'redlog-local-fixture', '--output-format', 'json', '--tools', 'Bash', '--allowedTools', 'Bash', '--max-turns', '3', '--setting-sources', 'user', '--disable-slash-commands', '--no-chrome', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], { cwd: work, env })
    let stderr = ''; child.stderr.on('data', (chunk) => { stderr += chunk }); child.stdout.resume()
    const timer = setTimeout(() => child.kill(), 60_000)
    try { const code = await new Promise<number | null>((done, fail) => { child.once('error', fail); child.once('close', done) }); expect(code, stderr).toBe(0) }
    finally { clearTimeout(timer); if (child.exitCode === null) child.kill() }

    // Claude Code did not run the command: the model got the guard's reason as the tool result.
    expect(JSON.stringify(toolResult)).toContain('RedLog scope guard: 10.0.0.9 is outside')
    await expect.poll(async () => (await page.evaluate(() => window.redlog.events.query({ agentType: 'system', limit: 200 })))
      .some((e) => e.data.subtype === 'agent_call_blocked' && e.data.tool_use_id === 'toolu_guard_real')).toBe(true)
    if (SHOTS) {
      await openView(page, 'timeline')
      await page.screenshot({ path: join(SHOTS, 'scope-guard-real-timeline-en-1600.png') })
    }
  } finally { server.closeAllConnections(); server.close(); await app.close() }
})
