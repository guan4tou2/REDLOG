import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { startCollector, type CapturedEvent } from './helpers/zsh-pty'

// #176. Which tmux pane a command ran in, recorded by the shell itself: the
// hooks ask tmux once when the shell starts (`_redlog_tmux_pin`,
// hooks/shell-common.sh) and send `tmux_pane` and `tmux_target` with every
// event after that.
//
// So this runs the adapters where an operator does: in a real tmux pane, on
// the pane's own pty, on a tmux server this file starts on its own socket
// (`-L`, under its own TMUX_TMPDIR, `-f /dev/null`), so a server the developer
// has running is never asked and never changed. Two panes in one window, so
// what is checked is that each shell names ITS pane and not the active one:
// the second pane is split off detached (`-d`), so the first keeps focus while
// the second shell starts and asks.

const tmux = requires('tmux')
const listen = requires('listen')
const pwsh = requires('pwsh')
const describeTmux = tmux.ok && listen.ok ? describe : describe.skip

const HOOKS = path.join(__dirname, '..', 'hooks')
const SESSION = 'redlog-pty'
const TOKEN = 'tmux-pane-token'

/** Waits for, rather than sleeps on: each poll reads what has arrived. */
async function until<T>(what: string, read: () => T | undefined, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = read()
    if (v !== undefined) return v
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

describeTmux('the tmux pane a command ran in', () => {
  let root = ''
  let socket = ''
  let collector: Awaited<ReturnType<typeof startCollector>>
  const env = (): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { ...process.env, TMUX_TMPDIR: root }
    delete e.TMUX
    delete e.TMUX_PANE
    return e
  }
  const tm = (...args: string[]): string => {
    const r = spawnSync('tmux', ['-L', socket, '-f', '/dev/null', ...args], { encoding: 'utf8', env: env(), timeout: 15_000 })
    if (r.status !== 0) throw new Error(`tmux ${args.join(' ')}: ${r.stderr || r.error?.message || `exit ${r.status}`}`)
    return r.stdout.trim()
  }

  /** A HOME the adapter believes RedLog is running in, with a project open. */
  function home(name: string, rc: string, rcFile: string): string {
    const dir = path.join(root, name)
    fs.mkdirSync(path.join(dir, '.redlog'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.redlog', 'api-port'), String(collector.port))
    fs.writeFileSync(path.join(dir, '.redlog', 'api-token'), TOKEN)
    fs.writeFileSync(path.join(dir, '.redlog', 'active-identity.json'), JSON.stringify({ engagementId: 'tmux-pty', operatorId: 'op' }))
    fs.writeFileSync(path.join(dir, rcFile), rc)
    return dir
  }

  const shells: Record<'zsh' | 'bash', (dir: string) => string> = {
    zsh: (dir) => `env HOME=${shq(dir)} ZDOTDIR=${shq(dir)} zsh -d -i`,
    bash: (dir) => `env HOME=${shq(dir)} bash --noprofile --rcfile ${shq(path.join(dir, '.bashrc'))} -i`
  }

  const ended = (command: string): CapturedEvent | undefined => collector.events.find((e) =>
    e.agentType === 'shell' && e.data.subtype === 'command_end' && e.data.command === command)

  /** Types `command` into `pane` once its shell has drawn a prompt, and returns
   *  the command's end as the collector received it. */
  async function run(pane: string, command: string): Promise<CapturedEvent> {
    await until(`a prompt in ${pane}`, () => (tm('capture-pane', '-p', '-t', pane).includes('READY>') ? true : undefined))
    tm('send-keys', '-t', pane, '-l', command)
    tm('send-keys', '-t', pane, 'Enter')
    return until(`command_end of ${command}`, () => ended(command))
  }

  beforeAll(async () => {
    // A short root: a unix socket path has a limit near 104 bytes on macOS.
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'rltm-'))
    socket = `rl${process.pid}`
    collector = await startCollector(TOKEN)
  }, 30_000)

  afterAll(async () => {
    try { tm('kill-server') } catch { /* already gone */ }
    await collector?.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  for (const kind of ['zsh', 'bash'] as const) {
    it(`${kind}: each pane's commands carry that pane's id and session:window.pane`, async () => {
      const rcFile = kind === 'zsh' ? '.zshrc' : '.bashrc'
      const prompt = kind === 'zsh' ? "PROMPT='READY> '" : "PS1='READY> '"
      const dir = home(`${kind}-home`, `${prompt}\nsource ${shq(path.join(HOOKS, kind === 'zsh' ? 'shell-zsh-hook.zsh' : 'shell-bash-hook.sh'))}\n`, rcFile)
      const session = `${SESSION}-${kind}`
      tm('new-session', '-d', '-s', session, '-x', '120', '-y', '40', shells[kind](dir))
      const first = tm('display-message', '-p', '-t', `${session}:0.0`, '#{pane_id}')
      // Detached: the first pane stays the active one while this shell starts.
      const second = tm('split-window', '-d', '-P', '-F', '#{pane_id}', '-t', `${session}:0`, shells[kind](dir))
      expect(tm('display-message', '-p', '-t', `${session}:0`, '#{pane_id}')).toBe(first)

      const a = await run(first, `echo tmux-first-${kind}`)
      const b = await run(second, `echo tmux-second-${kind}`)
      expect(a.data).toMatchObject({ tmux_pane: first, tmux_target: `${session}:0.0`, shell: kind })
      expect(b.data).toMatchObject({ tmux_pane: second, tmux_target: `${session}:0.1`, shell: kind })
      expect(first).not.toBe(second)
      // The start says the same as the end: it is the shell's, not the command's.
      const start = collector.events.find((e) => e.data.subtype === 'command_start' && e.data.command === `echo tmux-second-${kind}`)
      expect(start?.data).toMatchObject({ tmux_pane: second, tmux_target: `${session}:0.1` })
      tm('kill-session', '-t', session)
    }, 90_000)
  }

  it('a shell outside tmux sends neither field', async () => {
    // The same adapter, the same server reachable, and no `$TMUX`: an old
    // event and a shell outside tmux look exactly as they did before #176.
    const dir = home('outside-home', `PROMPT='READY> '\nsource ${shq(path.join(HOOKS, 'shell-zsh-hook.zsh'))}\n`, '.zshrc')
    const session = `${SESSION}-outside`
    tm('new-session', '-d', '-s', session, '-x', '120', '-y', '40', `env -u TMUX -u TMUX_PANE HOME=${shq(dir)} ZDOTDIR=${shq(dir)} zsh -d -i`)
    const end = await run(`${session}:0.0`, 'echo outside-tmux')
    expect(end.data).not.toHaveProperty('tmux_pane')
    expect(end.data).not.toHaveProperty('tmux_target')
    tm('kill-session', '-t', session)
  }, 90_000)

  ;(pwsh.ok ? it : it.skip)('pwsh: the PowerShell adapter names its pane too', async () => {
    const dir = path.join(root, 'pwsh-home')
    fs.mkdirSync(path.join(dir, '.redlog'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.redlog', 'api-port'), String(collector.port))
    fs.writeFileSync(path.join(dir, '.redlog', 'api-token'), TOKEN)
    fs.writeFileSync(path.join(dir, '.redlog', 'active-identity.json'), JSON.stringify({ engagementId: 'tmux-pty', operatorId: 'op' }))
    // The prompt first: the hook keeps the prompt it finds and chains to it,
    // and a prompt defined after it would replace the hook's. In the global
    // scope (`-Command`), as a profile is.
    const startup = `function global:prompt { 'READY> ' }; . '${path.join(HOOKS, 'shell-hook.ps1').replace(/'/g, "''")}'`
    const session = `${SESSION}-pwsh`
    tm('new-session', '-d', '-s', session, '-x', '120', '-y', '40', `env HOME=${shq(dir)} USERPROFILE=${shq(dir)} pwsh -NoLogo -NoProfile -NoExit -Command ${shq(startup)}`)
    const pane = tm('display-message', '-p', '-t', `${session}:0.0`, '#{pane_id}')
    await until('a pwsh prompt', () => (tm('capture-pane', '-p', '-t', pane).includes('READY>') ? true : undefined))
    tm('send-keys', '-t', pane, '-l', 'Write-Output tmux-pwsh')
    tm('send-keys', '-t', pane, 'Enter')
    const end = await until('a pwsh command with a tmux pane', () => collector.events.find((e) =>
      e.agentType === 'shell' && String(e.data.command ?? '').includes('tmux-pwsh') && e.data.tmux_pane !== undefined))
    expect(end.data).toMatchObject({ tmux_pane: pane, tmux_target: `${session}:0.0` })
    tm('kill-session', '-t', session)
  }, 90_000)
})
