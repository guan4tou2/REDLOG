import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { launchWithTempHome, openTestProject, openView, openSettingsPage, installOfficialAgentOnPlugins } from './helpers'

// #15, opt-in like claude-code-producer.spec.ts: an installed Claude Code
// binary, driven by a loopback model, runs one Bash call with the cause bridge
// on. The model's tool call runs `redlog-run`, so RedLog's own shell producer
// captures the command in the agent's Bash shell; the transcript then labels
// that call Verified. No real account, key, model or operator transcript is
// used; HOME is a temporary directory.

const REPO = resolve(__dirname, '..')
const CALL = 'toolu_redlog_cause_e2e'
const SHOTS = process.env.REDLOG_SCREENSHOT_DIR

test('a real Claude Code Bash call is shown as Verified when RedLog captured its command', async () => {
  test.skip(!process.env.REDLOG_CLAUDE_BIN, 'Requires an explicitly selected installed Claude Code binary')
  test.skip(process.platform === 'win32', 'The cause bridge is not offered on Windows')
  test.setTimeout(120_000)
  const { app, page, tmpHome } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  const command = `. '${REPO}/hooks/shell-common.sh' && redlog-run printf CAUSE_TOOL_OUTPUT`
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    if (!req.url?.includes('messages')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return }
    const finished = body.messages?.some((m: { content?: unknown }) => Array.isArray(m.content) && m.content.some((c: { type?: string }) => c.type === 'tool_result'))
    const content = finished ? { type: 'text', text: 'CAUSE_REPLY' }
      : { type: 'tool_use', id: CALL, name: 'Bash', input: { command, description: 'RedLog cause acceptance' } }
    const message = { id: 'msg_redlog_cause', type: 'message', role: 'assistant', model: 'redlog-local-fixture', content: [content], stop_reason: finished ? 'end_turn' : 'tool_use', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [event, data] of [
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: finished ? { type: 'text', text: '' } : { ...content, input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: finished ? { type: 'text_delta', text: content.text } : { type: 'input_json_delta', partial_json: JSON.stringify(content.input) } }],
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
    await openTestProject(page, 'Real-Claude-Code-cause')
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en')); await page.reload()
    await openView(page, 'settings'); await openSettingsPage(page, 'agents')
    await installOfficialAgentOnPlugins(page, 'claude-code')
    await openView(page, 'settings'); await openSettingsPage(page, 'agents')
    await app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }) }, work)
    await page.getByTestId('agent-add-path-claude-code').click(); await page.getByTestId('agent-enabled-claude-code').check()
    await page.getByTestId('agent-cause-bridge-toggle').check()
    await expect(page.getByTestId('agent-cause-bridge')).toHaveAttribute('data-state', 'on')
    const settings = JSON.parse(readFileSync(join(tmpHome, '.claude', 'settings.json'), 'utf8'))
    expect(Object.keys(settings.hooks)).toEqual(expect.arrayContaining(['SessionStart', 'PreToolUse']))

    // Only the user settings the bridge wrote; nothing of the operator's own home.
    const env = { PATH: process.env.PATH!, SHELL: '/bin/zsh', TMPDIR: process.env.TMPDIR ?? tmpHome, HOME: tmpHome, USERPROFILE: tmpHome, CLAUDE_CONFIG_DIR: join(tmpHome, '.claude'), ANTHROPIC_API_KEY: 'redlog-local-fixture', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
    const child = spawn(process.env.REDLOG_CLAUDE_BIN!, ['-p', 'CAUSE_PROMPT', '--session-id', randomUUID(), '--model', 'redlog-local-fixture', '--output-format', 'json', '--tools', 'Bash', '--allowedTools', 'Bash', '--max-turns', '3', '--setting-sources', 'user', '--disable-slash-commands', '--no-chrome', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], { cwd: work, env })
    let stdout = ''; let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk }); child.stderr.on('data', (chunk) => { stderr += chunk })
    const timer = setTimeout(() => child.kill(), 60_000)
    try { const code = await new Promise<number | null>((done, fail) => { child.once('error', fail); child.once('close', done) }); expect(code, stderr).toBe(0) }
    finally { clearTimeout(timer); if (child.exitCode === null) child.kill() }
    // The hooks added nothing the agent can see: the tool result is the command's own output.
    expect(stdout).not.toContain('REDLOG_CAUSE')

    const shell = () => page.evaluate(() => window.redlog.events.query({ agentType: 'shell', limit: 100 }))
    await expect.poll(async () => (await shell()).some((e) => (e.data as { agent_cause?: { tool_use_id?: string } }).agent_cause?.tool_use_id === CALL), { timeout: 30_000 }).toBe(true)
    const agent = () => page.evaluate(() => window.redlog.events.query({ agentType: 'agent', limit: 1000 }))
    await expect.poll(async () => (await agent()).some((e) => e.data.subtype === 'tool_call' && e.data.tool_use_id === 'toolu_redlog_cause_e2e'), { timeout: 30_000 }).toBe(true)

    await openView(page, 'search')
    await page.locator('#reading-tab-ai').click()
    const call = page.locator('#reading-panel-ai [data-block-id]').filter({ hasText: 'redlog-run printf CAUSE_TOOL_OUTPUT' })
    await expect(call.getByTestId('transcript-provenance')).toHaveAttribute('data-provenance', 'verified', { timeout: 15_000 })
    await expect(call.getByTestId('transcript-evidence')).toContainText('printf CAUSE_TOOL_OUTPUT')
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'real-claude-verified-en-1600.png') })
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally { server.closeAllConnections(); server.close(); await app.close() }
})
