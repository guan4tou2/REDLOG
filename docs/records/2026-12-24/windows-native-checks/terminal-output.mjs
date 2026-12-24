// #111 items 1-2 / #94: does a command typed into the built-in terminal get
// its own output recorded? Real PTY, real shell.
// node terminal-output.mjs <repo> <home> <shellId> [command ...]
// Typed one character at a time: pasted text with a newline in it is held by
// bash's bracketed paste. Each row's output is read from the recording at the
// offset and length the row carries.
// A WSL tab's hook asks Windows for the profile folder and gets the real one,
// not <home>. With a home of its own, name the folder for it:
//   HARNESS_EXTRA='{"_REDLOG_DIR":"/mnt/c/.../<home>/.redlog","WSLENV":"_REDLOG_DIR"}'
import { launch, openProject, sleep } from './harness.mjs'
const [repo, home, shellArg] = process.argv.slice(2)
const app = await launch(repo, home, { extraEnv: JSON.parse(process.env.HARNESS_EXTRA ?? "{}") })
try {
  const win = await app.page(/index\.html/)
  await openProject(win, 'win-native')
  const shells = await win.evaluate(`window.redlog.terminal.shells()`)
  console.log('shells', JSON.stringify(shells).slice(0, 700))
  const shell = (Array.isArray(shells) ? shells : shells?.shells ?? []).find((s) => (s.id ?? s) === shellArg || String(s.id ?? s).toLowerCase().includes(String(shellArg).toLowerCase()))
  if (!shell) throw new Error(`no shell ${shellArg}`)
  const id = 'chk-' + Date.now()
  await win.evaluate(`(async () => { window.__out = ''; window.redlog.terminal.onData(${JSON.stringify(id)}, (d) => { window.__out += d; window.redlog.terminal.ack(${JSON.stringify(id)}, d.length) }); return await window.redlog.terminal.spawn(${JSON.stringify(id)}, 120, 30, ${JSON.stringify(shell.id ?? shell)}) })()`)
  await sleep(8000)
  const type = async (line) => { for (const ch of line) { await win.evaluate(`window.redlog.terminal.write(${JSON.stringify(id)}, ${JSON.stringify(ch)})`); await sleep(15) } await win.evaluate(`window.redlog.terminal.write(${JSON.stringify(id)}, '\\r')`); await sleep(2500) }
  const commands = process.argv.slice(5).length ? process.argv.slice(5) : ['echo alpha-one', 'echo bravo-two', 'echo charlie-three']
  for (const c of commands) await type(c)
  await sleep(6000)
  const rows = await win.evaluate(`window.redlog.events.queryPage({ agentType: 'shell', limit: 200 }).then((r) => r.items.map((e) => ({ subtype: e.data?.subtype, command: e.data?.command, exit: e.data?.exit_code, id: e.data?.command_id, bytes: e.data?.output_bytes ?? e.data?.io?.bytes ?? null, disposition: e.data?.output_disposition, source: e.data?.source, shell: e.data?.shell, out: typeof e.data?.output === 'string' ? e.data.output.slice(0, 80) : undefined, ts: e.timestamp })))`)
  for (const r of rows.reverse()) console.log(JSON.stringify(r))
  const ends = await win.evaluate(`window.redlog.events.queryPage({ agentType: 'shell', limit: 200 }).then((r) => r.items.filter((e) => e.data?.subtype === 'command_end').map((e) => ({ command: e.data.command, exit: e.data.exit_code, io: e.data.io, ts: e.timestamp })))`)
  const fs = await import('node:fs')
  for (const e of ends.reverse()) {
    let text = null
    if (e.io && typeof e.io.off === 'number' && typeof e.io.len === 'number' && e.io.len > 0) {
      const fd = fs.openSync(e.io.ref, 'r'); const buf = Buffer.alloc(e.io.len); fs.readSync(fd, buf, 0, e.io.len, e.io.off); fs.closeSync(fd)
      // asciicast lines: [time, "o", "text"]
      text = buf.toString('utf8').split('\n').map((l) => { try { const a = JSON.parse(l); return a[1] === 'o' ? a[2] : '' } catch { return '' } }).join('').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '').trim()
    }
    console.log('END', JSON.stringify({ command: e.command, exit: e.exit, off: e.io?.off, len: e.io?.len, unbracketed: e.io?.unbracketed, truncated: e.io?.truncated, text: text === null ? null : text.slice(0, 160) }))
  }
  console.log('screen tail', JSON.stringify((await win.evaluate(`window.__out.slice(-1500)`))))
  await win.evaluate(`window.redlog.terminal.kill(${JSON.stringify(id)})`)
  await sleep(1500)
} catch (e) { console.log('ERROR', e.message) } finally { console.log('exit:', await app.quit()) }
