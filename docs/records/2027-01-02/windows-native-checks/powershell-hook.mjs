// #25 / #300 steps 1, 2, 3 and 5: the real Windows PowerShell 5.1 hook in a
// ConPTY outside RedLog. node powershell-hook.mjs <repo> <home>
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { createRequire } from 'node:module'
import { launch, openProject, sleep } from '../../2026-12-24/windows-native-checks/harness.mjs'
const [repo, home] = process.argv.slice(2)
const pty = createRequire(path.join(path.resolve(repo), 'package.json'))('node-pty')
const dot = path.join(home, '.redlog')
const count = (d) => fs.existsSync(path.join(dot, d)) ? fs.readdirSync(path.join(dot, d)).filter((f) => f.endsWith('.json')).length : 0
const stat = (a) => { const s = [...a].sort((x, y) => x - y); return `median ${s[s.length >> 1]} max ${s.at(-1)} ms (n=${s.length})` }
// Nothing typed here may reach the operator's own PSReadLine history file.
async function shell(env = {}, hook = true) {
  const e = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), ...env }
  for (const k of ['SHELL', 'MSYSTEM', 'PSModulePath']) delete e[k]
  const p = pty.spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-Command', 'Set-PSReadLineOption -HistorySaveStyle SaveNothing'], { cols: 150, rows: 40, cwd: home, env: e })
  let out = ''; p.onData((d) => { out += d })
  const until = async (s, from, ms = 30000) => { const end = Date.now() + ms; while (out.indexOf(s, from) < 0) { if (Date.now() > end) throw new Error(`no ${s}: ${JSON.stringify(out.slice(-400))}`); await sleep(1) } }
  let n = 0
  const run = async (line) => { // Enter to the next prompt; each prompt carries its number
    n++; p.write(line); await sleep(120); const from = out.length, t = performance.now(); p.write('\r'); await until(`RL${n}>`, from); return Math.round(performance.now() - t)
  }
  await until('PS ', 0)
  p.write("$global:rl=0; function prompt { $global:rl++; \"RL$($global:rl)> \" }\r"); n = 1; await until('RL1>', 0)
  if (hook) await run(`. '${path.join(path.resolve(repo), 'hooks/shell-hook.ps1')}'`)
  await sleep(1500)
  return { run, kill: () => p.kill(), pid: p.pid, out: () => out }
}
const batch = async (sh, label, k) => { const t = []; for (let i = 1; i <= k; i++) { t.push(await sh.run(`echo ${label}-${i}`)); await sleep(150) } return t }
let app = await launch(repo, home)
const rowsOf = (win, label) => win.evaluate(`window.redlog.events.queryPage({ agentType: 'shell', limit: 400 }).then((r) => r.items.filter((e) => new RegExp('^(echo|cmd /c).*${label}').test(e.data?.command ?? '')).map((e) => [e.data.subtype, e.data.command, e.timestamp, e.data.exit_code ?? null]).sort((a, b) => a[2] - b[2]))`)
const pairs = (rows) => `${rows.filter((r) => r[0] === 'command_start').length} starts, ${rows.filter((r) => r[0] === 'command_end').length} ends`
try {
  let win = await app.page(/index\.html/); await openProject(win, 'ps-hook')
  const bare = await shell({}, false); console.log('0 no hook        ', stat(await batch(bare, 'bare', 10))); bare.kill()
  const a = await shell(); console.log('1 recording      ', stat(await batch(a, 'live', 10)))
  await sleep(4000)
  const live = await rowsOf(win, 'live-'); const order = live.filter((r) => r[0] === 'command_start').map((r) => r[1].split('-').pop()).join(',')
  console.log('1 rows:', pairs(live), '| order', order, '| outbox', count('outbox'), 'pending', count('pending'))
  const off = await shell({ REDLOG_SENDER: 'off' }); console.log('5 SENDER=off     ', stat(await batch(off, 'off', 5))); await sleep(2000)
  console.log('5 rows:', pairs(await rowsOf(win, 'off-')))
  // Step 2: the app dies and leaves the port file.
  app.kill(); await sleep(2500)
  console.log('api-port left', fs.existsSync(path.join(dot, 'api-port')), 'identity left', fs.existsSync(path.join(dot, 'active-identity.json')))
  console.log('2 stale port     ', stat(await batch(a, 'stale', 5))); await sleep(9000)
  console.log('2 outbox', count('outbox'), 'pending', count('pending'))
  // Step 3: something accepts on the port and never answers; the window is closed.
  const port = Number(fs.readFileSync(path.join(dot, 'api-port'), 'utf8')); const socks = new Set()
  const mute = net.createServer((s) => { socks.add(s); s.on('error', () => {}) }); await new Promise((r) => mute.listen(port, '127.0.0.1', r))
  const c = await shell(); console.log('3 never answers  ', stat(await batch(c, 'closed', 4)))
  const before = { outbox: count('outbox'), pending: count('pending') }; c.kill(); await sleep(12000)
  console.log('3 before close', JSON.stringify(before), 'after close', JSON.stringify({ outbox: count('outbox'), pending: count('pending') }))
  const d = await shell(); await sleep(3000); console.log('3 after a new shell', JSON.stringify({ outbox: count('outbox'), pending: count('pending') })); d.kill()
  for (const s of socks) s.destroy(); mute.close(); a.kill(); off.kill(); await sleep(1500)
  app = await launch(repo, home, { inspectPort: 9411, cdpPort: 9412 }); win = await app.page(/index\.html/); await openProject(win, 'ps-hook'); await sleep(35000)
  console.log('replayed stale:', pairs(await rowsOf(win, 'stale-')), '| closed:', pairs(await rowsOf(win, 'closed-')), '| pending', count('pending'))
} catch (e) { console.log('ERROR', e.stack) } finally { console.log('exit:', await app.quit()); process.exit(0) }
