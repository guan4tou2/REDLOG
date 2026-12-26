// Starts the built app from <repo>/out with its own home and talks to it with
// no test tool attached: the main process over the Node inspector, pages over
// the DevTools port, both with Runtime.evaluate only.
// Written on Windows 11; it also runs on macOS (the Electron binary inside
// Electron.app, and a plain kill instead of taskkill). Other OSes are untested.
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function session(url) {
  const ws = new WebSocket(url)
  let seq = 0
  const waiting = new Map()
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id) } }
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error(`cannot connect ${url}`)) })
  const send = async (method, params = {}) => { await ready; return new Promise((res) => { const id = ++seq; waiting.set(id, res); ws.send(JSON.stringify({ id, method, params })) }) }
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.result?.exceptionDetails) throw new Error(`evaluate: ${r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text}`)
    return r.result?.result?.value
  }
  return { send, evaluate, close: () => ws.close() }
}

export async function launch(repo, home, { inspectPort = 9401, cdpPort = 9402, extraEnv = {} } = {}) {
  fs.mkdirSync(path.join(home, 'AppData', 'Roaming'), { recursive: true })
  const e = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), ...extraEnv }
  for (const k of ['SHELL', 'MSYSTEM', 'REDLOG_E2E', 'NODE_ENV', 'MSYS_NO_PATHCONV']) delete e[k]
  const child = spawn(path.join(repo, process.platform === 'darwin' ? 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron' : 'node_modules/electron/dist/electron.exe'),
    [`--inspect=${inspectPort}`, path.join(repo, 'out/main/index.js'), `--remote-debugging-port=${cdpPort}`], { cwd: repo, env: e, stdio: 'ignore' })
  const kill = () => process.platform === 'win32' ? spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']) : (() => { try { child.kill('SIGKILL') } catch {} })()
  const targets = async (port) => { try { return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() } catch { return [] } }
  let main
  for (let i = 0; i < 120 && !main; i++) { await sleep(500); const t = (await targets(inspectPort))[0]; if (t) main = session(t.webSocketDebuggerUrl) }
  if (!main) { kill(); throw new Error('main inspector did not come up') }
  const page = async (pattern, timeoutMs = 60_000) => {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) { const t = (await targets(cdpPort)).find((x) => x.type === 'page' && pattern.test(x.url)); if (t) return session(t.webSocketDebuggerUrl); await sleep(500) }
    throw new Error(`no page ${pattern}`)
  }
  // The quit guard asks; nobody is here to answer. Answered "Stop and quit" so
  // the app leaves through its ordinary quit path.
  const quit = async () => {
    try {
      await main.evaluate(`(() => { const { dialog, app } = process.mainModule.require('electron'); dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); setTimeout(() => app.quit(), 50); return true })()`)
      await sleep(300); main.close()
      for (let i = 0; i < 40; i++) { await sleep(500); if (child.exitCode !== null) return 'quit' }
    } catch { /* fall through */ }
    kill(); return 'killed'
  }
  return { child, main, page, quit, kill }
}

export async function openProject(win, name) {
  // Through the bridge, as e2e/helpers.ts openTestProject does: the picker's
  // markup changed with UI v2 and had no data-testid="project-row" left.
  const until = async (expr, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await win.evaluate(expr)) return true } catch {} await sleep(300) } throw new Error(`timeout: ${expr}`) }
  await until(`!!window.redlog?.project`)
  await win.evaluate(`localStorage.setItem('redlog-locale', 'en')`)
  await win.evaluate(`(async () => { const l = await window.redlog.project.list(); const p = l.find((x) => x.name === ${JSON.stringify(name)}) ?? await window.redlog.project.create(${JSON.stringify(name)}); await window.redlog.project.open(p.id); return true })()`)
  await win.send('Page.reload'); await sleep(2500)
  await until(`!!document.querySelector('[data-testid="view-root"]')`)
  await sleep(3000)
}
