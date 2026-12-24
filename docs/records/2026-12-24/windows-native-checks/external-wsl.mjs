// #36 / #102: an external WSL bash (not a tab of the app) with the hook of this
// build loaded from an rc file, typed into through a pty that `script` makes.
// node external-wsl.mjs <repo> <home> <distro> <rcfile-as-seen-in-wsl> <label>
import { spawn } from 'node:child_process'
import { launch, openProject, sleep } from './harness.mjs'
const [repo, home, distro, rc, label] = process.argv.slice(2)
const app = await launch(repo, home)
try {
  const win = await app.page(/index\.html/)
  await openProject(win, 'win-native')
  const since = Date.now()
  const sh = spawn('wsl.exe', ['-d', distro, '--', 'env', 'TERM=xterm-256color', 'script', '-qfc', `bash --rcfile ${rc} -i`, '/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
  let screen = ''
  sh.stdout.on('data', (d) => { screen += d }); sh.stderr.on('data', (d) => { screen += d })
  await sleep(7000)
  const pre = process.env.DIAG ? ['echo DIAG FN=$(declare -F | grep -c redlog) DIR=${_REDLOG_DIR: -24} RUN=$(_redlog_is_running; echo $?) REC=$(_redlog_is_recording; echo $?) SRC=$_REDLOG_EVENT_SOURCE TTY=$(tty) PC=$(declare -p PROMPT_COMMAND | head -c 120)'] : []
  const lines = [...pre, `echo ${label}-one`, `echo ${label}-two; echo $BASH_VERSION`, `ls /nonexistent-${label}`, 'exit']
  for (const l of lines) { sh.stdin.write(l + '\n'); await sleep(3500) }
  const code = await Promise.race([new Promise((r) => sh.on('exit', r)), sleep(15000).then(() => 'still running')])
  await sleep(6000)
  const rows = await win.evaluate(`window.redlog.events.queryPage({ agentType: 'shell', limit: 200 }).then((r) => r.items.filter((e) => e.timestamp >= ${since}).map((e) => ({ subtype: e.data?.subtype, command: e.data?.command, exit: e.data?.exit_code ?? null, reason: e.data?.reason ?? e.data?.boundary ?? null, source: e.data?.source, shell: e.data?.shell, id: (e.data?.command_id ?? '').slice(0, 8), out: e.data?.output_bytes ?? null, ts: e.timestamp })).sort((a, b) => a.ts - b.ts))`)
  for (const r of rows) console.log('ROW', JSON.stringify(r))
  console.log('shell exit:', code)
  console.log('screen', JSON.stringify(screen.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(0, 1500)))
  if (code === 'still running') sh.kill()
} catch (e) { console.log('ERROR', e.message) } finally { console.log('exit:', await app.quit()) }
