// #272 on Windows (#163): on Settings > AI agent capture, the Claude Code row's
// "Link the commands Claude Code runs to its tool calls" is not offered: the
// row says so and the checkbox is disabled.
//
//   node agents-page.mjs <repo> <home>
//
// <home> is a throwaway home, and the app is started with CLAUDE_CONFIG_DIR
// inside it (harness.mjs), so the real ~/.claude is neither read nor written.
// RedLog's Claude Code capture is installed (a plugin under the throwaway
// home's .redlog) so that the row shows; then the checkbox is clicked once to
// see that nothing happens.
import fs from 'node:fs'
import path from 'node:path'
import { launch, sleep } from '../../2026-12-24/windows-native-checks/harness.mjs'

const [repo, home] = process.argv.slice(2)
const out = (step, o = {}) => console.log(JSON.stringify({ step, ...o }))
const app = await launch(repo, home)
try {
  const win = await app.page(/index\.html/)
  const until = async (expr, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await win.evaluate(expr).catch(() => false)) return true; await sleep(300) } throw new Error(`timeout: ${expr}`) }
  const clickText = (text) => win.evaluate(`(() => { const e = [...document.querySelectorAll('button, a, [role="button"], [role="tab"], [role="link"]')].find((x) => x.textContent.trim().replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})); if (!e) return false; e.click(); return true })()`)
  await until(`!!window.redlog && !!document.querySelector('[data-testid="project-picker"]')`)
  await win.evaluate(`localStorage.setItem('redlog-locale', 'en')`)
  const id = await win.evaluate(`window.redlog.project.create('agents-native').then((p) => p.id)`)
  await win.evaluate(`window.redlog.project.open(${JSON.stringify(id)}).then(() => true)`)
  await win.send('Page.reload'); await sleep(4000)
  await until(`!!window.redlog && !document.querySelector('[data-testid="project-picker"]')`)

  out('1 open Config', { clicked: await win.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') ?? '').startsWith('Config')); if (!b) return false; b.click(); return true })()`) })
  await until(`!!document.querySelector('[data-testid="settings-content"]')`)
  out('1 open AI agent capture', { clicked: await clickText('AI agent capture') })
  await until(`document.querySelector('[data-testid="settings-content"]')?.getAttribute('data-page') === 'agents'`)
  await until(`!!document.querySelector('[data-testid="agent-source-claude-code"]')`)
  // The option is part of an installed capture's row. Install Claude Code
  // capture: a plugin in the throwaway home's .redlog, nothing of Claude Code's.
  out('1 install Claude Code capture', { clicked: await win.evaluate(`(() => { const b = document.querySelector('[data-testid="agent-install-claude-code"]'); if (!b) return false; b.click(); return true })()`) })
  await until(`!!document.querySelector('[data-testid="agent-cause-bridge"]')`, 30_000).catch(() => {})
  await until(`document.querySelector('[data-testid="agent-cause-bridge"]')?.getAttribute('data-state') !== 'loading'`, 20_000).catch(() => {})

  const read = () => win.evaluate(`(() => { const row = document.querySelector('[data-testid="agent-cause-bridge"]'); const box = document.querySelector('[data-testid="agent-cause-bridge-toggle"]'); return row ? { state: row.getAttribute('data-state'), label: row.querySelector('label')?.textContent.trim() ?? null, note: document.getElementById('agent-cause-bridge-note')?.textContent.trim() ?? null, checkbox: box ? { disabled: box.disabled, checked: box.checked, ariaDisabled: box.getAttribute('aria-disabled') } : null, text: row.textContent.trim().replace(/\\s+/g, ' ') } : null })()`)
  out('2 the cause-bridge row', { platform: process.platform, row: await read(), status: await win.evaluate(`window.redlog.agents.causeBridge().catch((e) => ({ threw: e.message }))`) })
  await win.evaluate(`document.querySelector('[data-testid="agent-cause-bridge-toggle"]')?.click()`)
  await sleep(1500)
  out('2 after a click on the checkbox', { row: await read() })
  const claude = path.join(home, '.claude')
  out('3 Claude Code settings in the throwaway home', { folder: fs.existsSync(claude), settingsJson: fs.existsSync(path.join(claude, 'settings.json')) })
  out('3 the other agents on the page', { rows: await win.evaluate(`[...document.querySelectorAll('[data-testid^="agent-source-"]')].map((e) => ({ id: e.getAttribute('data-testid'), detected: e.getAttribute('data-detected') }))`) })
} catch (e) { out('ERROR', { message: e.message }) } finally { out('exit', { how: await app.quit() }) }
