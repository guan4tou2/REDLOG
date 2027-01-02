// #101 steps 1-3, #111 item 1, #36 steps 1-3, #102 `exit 3`: WSL in NAT mode.
// node wsl-nat.mjs <repo> <home>
// Built-in tabs for each distro, and an external kali bash with four rc files.
// The app has a throwaway home; `_REDLOG_DIR` names it for the WSL side.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { launch, openProject, sleep } from '../../2026-12-24/windows-native-checks/harness.mjs'
const [repo, home] = process.argv.slice(2)
const wsl = (p) => '/mnt/' + p[0].toLowerCase() + path.resolve(p).slice(2).replace(/\\/g, '/')
const dir = wsl(path.join(home, '.redlog'))
fs.mkdirSync(home, { recursive: true })
const app = await launch(repo, home, { extraEnv: { _REDLOG_DIR: dir, WSLENV: '_REDLOG_DIR' } })
const strip = (s) => s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '')
function slice(io) {
  if (!io || !(io.len > 0)) return null
  const fd = fs.openSync(io.ref, 'r'); const b = Buffer.alloc(io.len); fs.readSync(fd, b, 0, io.len, io.off); fs.closeSync(fd)
  return strip(b.toString('utf8').split('\n').map((l) => { try { const a = JSON.parse(l); return a[1] === 'o' ? a[2] : '' } catch { return '' } }).join('')).trim()
}
try {
  const win = await app.page(/index\.html/)
  await openProject(win, 'wsl-nat')
  console.log('getNetworkMode', await win.evaluate('window.redlog.wsl.getNetworkMode()'))
  const shells = await win.evaluate('window.redlog.terminal.shells()')
  const list = Array.isArray(shells) ? shells : shells.shells
  console.log('shells', JSON.stringify(list))
  const since = Date.now()
  const tab = async (match) => {
    const sh = list.find((s) => JSON.stringify(s).includes(match)); const id = JSON.stringify('nat-' + match)
    await win.evaluate(`(async () => { (window.__o ??= {})[${id}] = ''; window.redlog.terminal.onData(${id}, (d) => { window.__o[${id}] += d; window.redlog.terminal.ack(${id}, d.length) }); await window.redlog.terminal.spawn(${id}, 160, 30, ${JSON.stringify(sh.id ?? sh)}) })()`)
    await sleep(12000)
    // The operator's own history file stays as it was.
    for (const line of ['unset HISTFILE', `echo ${match}-one`, `echo ${match}-two`, `echo ${match}-three`, '(exit 3)', 'redlog status']) {
      for (const ch of line + '\r') await win.evaluate(`window.redlog.terminal.write(${id}, ${JSON.stringify(ch)})`)
      await sleep(2200)
    }
    return strip(await win.evaluate(`window.__o[${id}]`))
  }
  const hook = wsl(path.join(repo, 'hooks/shell-bash-hook.sh'))
  const external = async (label, extra) => {
    const rc = path.join(home, `rc-${label}`)
    fs.writeFileSync(rc, `HISTFILE=/tmp/redlog-nat-${label}.hist\nexport _REDLOG_DIR='${dir}'\nsource ~/.bashrc\nHISTFILE=/tmp/redlog-nat-${label}.hist\nsource "${hook}"\n${extra}\n`)
    const sh = spawn('wsl.exe', ['-d', 'kali-linux', '--', 'env', 'TERM=xterm-256color', 'script', '-qfc', `bash --rcfile ${wsl(rc)} -i`, '/dev/null'])
    let screen = ''; sh.stdout.on('data', (d) => { screen += d }); sh.stderr.on('data', (d) => { screen += d })
    await sleep(9000)
    for (const l of ['false', '(exit 3)', `echo ok-${label}`, 'redlog status', 'exit 3']) { sh.stdin.write(l + '\n'); await sleep(2000) }
    const code = await Promise.race([new Promise((r) => sh.exitCode !== null ? r(sh.exitCode) : sh.on('exit', r)), sleep(8000).then(() => 'still running')])
    if (code === 'still running') sh.kill()
    return { code, screen: strip(screen) }
  }
  const u = await tab('Ubuntu-24.04'), k = await tab('kali-linux') // one at a time: timing matters to the tailer
  const ext = await Promise.all([external('stock', ''), external('append', 'PROMPT_COMMAND="$PROMPT_COMMAND; history -a"'),
    external('prepend', 'myprecmd() { :; }\nPROMPT_COMMAND="myprecmd;$PROMPT_COMMAND"')])
  const typedBy = Date.now()
  const statusLine = (s) => s.split('\n').filter((l) => /RedLog not|recording enabled|not recorded|kept and|output/.test(l)).slice(-2)
  console.log('STATUS built-in ubuntu', JSON.stringify(statusLine(u)))
  console.log('STATUS built-in kali', JSON.stringify(statusLine(k)))
  ext.forEach((e, i) => console.log('STATUS external', ['stock', 'append', 'prepend'][i], e.code, JSON.stringify(statusLine(e.screen))))
  await sleep(50000) // the drain takes the spool in every 30 s
  const rows = (await win.evaluate(`window.redlog.events.queryPage({ agentType: 'shell', limit: 400 }).then((r) => r.items.filter((e) => e.timestamp >= ${since} && /^command_/.test(e.data?.subtype ?? '')).map((e) => ({ ...e.data, ts: e.timestamp })))`)).sort((a, b) => a.ts - b.ts)
  const ends = rows.filter((r) => r.subtype !== 'command_start')
  for (const r of ends) console.log('END', JSON.stringify({ c: r.command, x: r.exit_code ?? null, st: r.subtype, t: String(r.terminalId ?? r.terminal_id ?? '').slice(0, 24), out: slice(r.io)?.slice(0, 110) ?? (typeof r.stdout === 'string' ? strip(r.stdout).slice(0, 110) : null), d: r.output_disposition, reason: r.reason ?? r.output_reason }))
  const ids = ends.map((r) => r.command_id).filter(Boolean); console.log('command ids ended twice', ids.filter((x, i) => ids.indexOf(x) !== i).length)
  if (ends[0]) console.log('fields', Object.keys(ends[0]).join(' '))
  console.log('starts', rows.filter((r) => r.subtype === 'command_start').length, 'ends', rows.filter((r) => r.subtype === 'command_end').length)
  console.log('left in pending', fs.existsSync(path.join(home, '.redlog/pending')) ? fs.readdirSync(path.join(home, '.redlog/pending')).length : 0, 'waited s', Math.round((Date.now() - typedBy) / 1000))
  if (process.env.SHOW) console.log(u.slice(-1500), '\n=====\n', k.slice(-1500), '\n=====\n', ext.map((e) => e.screen.slice(-1500)).join('\n=====\n'))
} catch (e) { console.log('ERROR', e.stack) } finally { console.log('exit:', await app.quit()) }
