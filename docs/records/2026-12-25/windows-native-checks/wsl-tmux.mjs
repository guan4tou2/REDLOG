// #176 / #232 item 1 (#163): bash and zsh in tmux panes inside a WSL distro,
// with this build's hook loaded from an rc file, reaching the RedLog that runs
// on Windows. Every event of a pane must carry that pane's `tmux_pane` and
// `tmux_target`, and the timeline must name the terminal by them.
//
//   node wsl-tmux.mjs <repo> <home> <distro>
//
// <home> is a throwaway home. The distro's own rc files, its `~/.redlog` and
// any tmux server already running there are not touched: the panes live in a
// server of their own (`tmux -L redlog-win25`), which is killed at the end, and
// the hook is told where the app's folder is instead of resolving it.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { launch, sleep } from '../../2026-12-24/windows-native-checks/harness.mjs'

const [repo, home, distro] = process.argv.slice(2)
const SOCKET = 'redlog-win25'
const out = (step, o = {}) => console.log(JSON.stringify({ step, ...o }))
const mnt = (p) => path.resolve(p).replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`).replace(/\\/g, '/')
const wsl = (script) => {
  const r = spawnSync('wsl.exe', ['-d', distro, '--exec', 'bash', '-c', script], { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
  return (r.stdout + r.stderr).replace(/\0/g, '').trim()
}
const tmux = (args) => wsl(`tmux -L ${SOCKET} ${args}`)

const rcDir = path.join(home, 'rc')
fs.mkdirSync(path.join(rcDir, 'zsh'), { recursive: true })
const dir = `${mnt(home)}/.redlog`
fs.writeFileSync(path.join(rcDir, 'bashrc'), `export _REDLOG_DIR='${dir}'\nHISTFILE=/dev/null\nPS1='\\$ '\nsource '${mnt(repo)}/hooks/shell-bash-hook.sh'\n`)
fs.writeFileSync(path.join(rcDir, 'zsh', '.zshrc'), `export _REDLOG_DIR='${dir}'\nHISTFILE=/dev/null\nPS1='%# '\nsource '${mnt(repo)}/hooks/shell-zsh-hook.zsh'\n`)
const bash = `bash --rcfile '${mnt(rcDir)}/bashrc' -i`
const zsh = `env ZDOTDIR='${mnt(rcDir)}/zsh' zsh -i`

out('0 distro', { distro, tmux: wsl('tmux -V'), bash: wsl('echo $BASH_VERSION'), zsh: wsl('zsh --version'), networking: wsl('wslinfo --networking-mode') })
const app = await launch(repo, home)
try {
  const win = await app.page(/index\.html/)
  // Made and opened over the bridge, then the page is loaded again so that it
  // shows the open project.
  const until = async (expr, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await win.evaluate(expr).catch(() => false)) return true; await sleep(300) } throw new Error(`timeout: ${expr}`) }
  await until(`!!window.redlog && !!document.querySelector('[data-testid="project-picker"]')`)
  await win.evaluate(`localStorage.setItem('redlog-locale', 'en')`)
  const id = await win.evaluate(`window.redlog.project.create('tmux-native').then((p) => p.id)`)
  await win.evaluate(`window.redlog.project.open(${JSON.stringify(id)}).then(() => true)`)
  await win.send('Page.reload'); await sleep(4000)
  await until(`!!window.redlog && !document.querySelector('[data-testid="project-picker"]')`)
  out('0 project open', { pickerGone: true })
  const since = Date.now()

  // Two windows. `op:0` holds bash, bash and zsh; `op:1` holds one bash, so a
  // target is seen to carry the window as well as the pane.
  tmux(`-f /dev/null new-session -d -s op -x 200 -y 50 "${bash}"`)
  tmux(`split-window -t op:0 "${bash}"`)
  tmux(`split-window -t op:0 "${zsh}"`)
  tmux(`new-window -t op "${bash}"`)
  await sleep(9000)
  const panes = tmux(`list-panes -a -F '#{pane_id} #{session_name}:#{window_index}.#{pane_index} #{pane_current_command}'`).split('\n').map((l) => { const [id, target, cmd] = l.split(' '); return { id, target, cmd } })
  out('1 panes as tmux lists them', { panes })

  for (const p of panes) {
    const tag = `pane-${p.id.slice(1)}`
    tmux(`send-keys -t '${p.id}' 'echo ${tag}-one' Enter`); await sleep(2500)
    tmux(`send-keys -t '${p.id}' 'ls /nonexistent-${tag}' Enter`); await sleep(2500)
  }
  await sleep(6000)

  const rows = await win.evaluate(`window.redlog.events.queryPage({ agentType: 'shell', limit: 500 }).then((r) => r.items.filter((e) => e.timestamp >= ${since}).map((e) => ({ subtype: e.data?.subtype, command: e.data?.command ?? null, exit: e.data?.exit_code ?? null, shell: e.data?.shell ?? null, pane: e.data?.tmux_pane ?? null, target: e.data?.tmux_target ?? null, terminal: e.data?.terminalId ?? null, capturedBy: e.data?.captured_by ?? null })))`)
  const commands = rows.filter((r) => r.subtype === 'command_start' || r.subtype === 'command_end')
  out('2 shell events received', { starts: commands.filter((r) => r.subtype === 'command_start').length, ends: commands.filter((r) => r.subtype === 'command_end').length,
    withoutPane: commands.filter((r) => !r.pane).length, capturedBy: [...new Set(commands.map((r) => r.capturedBy))] })
  for (const p of panes) {
    const tag = `pane-${p.id.slice(1)}`
    // What was typed into this pane, wherever the events say it came from.
    const typedHere = commands.filter((r) => r.subtype === 'command_start' && r.command?.includes(tag))
    // What the events say came from this pane.
    const saysHere = commands.filter((r) => r.pane === p.id)
    out('2 events of a pane', { pane: p.id, target: p.target, shellInPane: p.cmd,
      typedHere: typedHere.length, typedHereCarryThisPane: typedHere.every((r) => r.pane === p.id && r.target === p.target),
      startsSayingThisPane: saysHere.filter((r) => r.subtype === 'command_start').length, endsSayingThisPane: saysHere.filter((r) => r.subtype === 'command_end').length,
      exits: saysHere.filter((r) => r.subtype === 'command_end').map((r) => r.exit),
      onlyItsOwnCommands: saysHere.filter((r) => r.subtype === 'command_start').every((r) => r.command?.includes(tag)),
      targets: [...new Set(saysHere.map((r) => r.target))], shells: [...new Set(saysHere.map((r) => r.shell))], terminals: new Set(saysHere.map((r) => r.terminal)).size })
  }
  out('2 events with a pane tmux did not list', { count: commands.filter((r) => r.pane && !panes.some((p) => p.id === r.pane)).length })

  // The names the page gives the terminals: text, and the `title` and
  // `aria-label` a lane header or a mark carries. English.
  await win.evaluate(`[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Timeline'))?.click()`)
  await until(`!!document.querySelector('[data-testid="timeline-command-tracks"]')`, 30_000).catch(() => {})
  await sleep(2500)
  const named = await win.evaluate(`({ tracks: document.querySelectorAll('[data-testid="timeline-command-track"]').length, labels: [...document.querySelectorAll('[data-testid="timeline-track-label"]')].map((e) => ({ text: e.textContent.trim(), title: e.getAttribute('title') })), marks: document.querySelectorAll('[data-testid="timeline-interval-mark"]').length, timeline: !!document.querySelector('[data-testid="timeline-command-tracks"]') })`)
  out('3 terminal rows on the timeline', named)
  // The detail of one row: select the first command of the zsh pane.
  const zshPane = panes.find((p) => p.cmd === 'zsh')
  if (zshPane) {
    const clicked = await win.evaluate(`(() => { const row = [...document.querySelectorAll('[data-testid="timeline-command-track"]')].find((r) => r.querySelector('[data-testid="timeline-track-label"]')?.textContent.includes('${zshPane.target}')); const mark = row?.querySelector('[data-testid="timeline-interval-mark"]'); if (!mark) return false; mark.click(); return true })()`)
    await sleep(1200)
    out('3 detail of a zsh row', { clicked, detail: await win.evaluate(`document.querySelector('[data-testid="detail-tmux"]')?.textContent ?? null`) })
  }
} catch (e) { out('ERROR', { message: e.message }) } finally {
  out('tmux server', { killed: tmux('kill-server') || 'ok', left: wsl(`tmux -L ${SOCKET} ls 2>&1 | head -1`) })
  out('exit', { how: await app.quit() })
}
