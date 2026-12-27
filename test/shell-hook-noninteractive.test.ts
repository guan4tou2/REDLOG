import { describe, it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findShellTarget, hookPath, runInShell, type ShellTarget } from './helpers/zsh-pty'
import { requires } from './helpers/requires'

// A shell that runs a script is not a terminal, and the recorder does not load
// in it. `zsh -i -c` (interactive, but its commands come from the argument), a `.bashrc` read by a non-interactive bash (macOS has no
// early return in it; an ssh remote command; BASH_ENV) and a script that
// sources the rc file all reached the adapters, which had no guard of their
// own. `REDLOG_HOOK_NONINTERACTIVE=1` loads it anyway: the test helpers that
// drive the hook from `bash -c` / `zsh -c` set it in test/setup.ts, and these
// cases take it away again.
//
// The built-in pane is interactive: the app starts the shell on a PTY with no
// `-c` and types the `source` line into it (src/main/terminal-manager.ts).

const target: ShellTarget | null = findShellTarget()
const describeShell = target ? describe : describe.skip

function script(body: string): string {
  return `set -u
work=$(mktemp -d "\${TMPDIR:-/tmp}/redlog-nonint.XXXXXX")
trap 'rm -rf "$work"' EXIT
export HOME="$work/home" ZDOTDIR="$work/home"
mkdir -p "$HOME/.redlog"
unset REDLOG_HOOK_NONINTERACTIVE _REDLOG_DIR REDLOG_TERMINAL REDLOG_TERMINAL_ID REDLOG_EXTERNAL_SESSION
export REDLOG_SENDER=off
export ZSH_HOOK='${hookPath(target!, 'shell-zsh-hook.zsh')}'
export BASH_HOOK='${hookPath(target!, 'shell-bash-hook.sh')}'
${body}
`
}

async function run(body: string): Promise<string> {
  const r = await runInShell(target!, script(body), { timeoutMs: 60_000 })
  return r.stdout + r.stderr
}

const ZSH_PROBE = `(( $+functions[_redlog_send_event] )) && echo "@@LOADED" || echo "@@SKIPPED"; (( $+functions[redlog] )) && echo "@@REDLOG" || true`
const BASH_PROBE = `declare -F _redlog_send_event >/dev/null && echo "@@LOADED" || echo "@@SKIPPED"; declare -F redlog >/dev/null && echo "@@REDLOG" || true`

describeShell('the shell hook loads only in an interactive shell', () => {
  it('zsh -c: not loaded, nothing said, status 0', async () => {
    const out = await run(`zsh -f -c 'source "$1"; echo "rc=$?"; ${ZSH_PROBE}' zsh "$ZSH_HOOK"`)
    expect(out).toContain('@@SKIPPED')
    expect(out).not.toContain('@@REDLOG')
    expect(out).toContain('rc=0')
    expect(out).not.toContain('[redlog]')
  }, 90_000)

  it('zsh -i -c: not loaded', async () => {
    const out = await run(`zsh -f -i -c 'source "$1"; ${ZSH_PROBE}' zsh "$ZSH_HOOK" 2>&1`)
    expect(out).toContain('@@SKIPPED')
  }, 90_000)

  it('zsh -c with REDLOG_HOOK_NONINTERACTIVE=1: loaded', async () => {
    const out = await run(`REDLOG_HOOK_NONINTERACTIVE=1 zsh -f -c 'source "$1"; ${ZSH_PROBE}' zsh "$ZSH_HOOK"`)
    expect(out).toContain('@@LOADED')
    expect(out).toContain('@@REDLOG')
  }, 90_000)

  it('interactive zsh: loaded', async () => {
    const out = await run(`printf '%s\\n' 'source "$ZSH_HOOK"' '${ZSH_PROBE.replace(/'/g, `'\\''`)}' | zsh -f -i 2>&1`)
    expect(out).toContain('@@LOADED')
  }, 90_000)

  it('bash -c: not loaded, nothing said, status 0', async () => {
    const out = await run(`bash --norc -c 'source "$1"; echo "rc=$?"; ${BASH_PROBE}' bash "$BASH_HOOK"`)
    expect(out).toContain('@@SKIPPED')
    expect(out).not.toContain('@@REDLOG')
    expect(out).toContain('rc=0')
    expect(out).not.toContain('[redlog]')
  }, 90_000)

  it('bash -i -c: not loaded', async () => {
    const out = await run(`bash --norc -i -c 'source "$1"; ${BASH_PROBE}' bash "$BASH_HOOK" 2>&1`)
    expect(out).toContain('@@SKIPPED')
  }, 90_000)

  it('a .bashrc read through BASH_ENV by a script: not loaded', async () => {
    const out = await run(`printf 'source "%s"\\n' "$BASH_HOOK" > "$work/bashrc"
BASH_ENV="$work/bashrc" bash -c '${BASH_PROBE}'`)
    expect(out).toContain('@@SKIPPED')
  }, 90_000)

  it('bash -c with REDLOG_HOOK_NONINTERACTIVE=1: loaded', async () => {
    const out = await run(`REDLOG_HOOK_NONINTERACTIVE=1 bash --norc -c 'source "$1"; ${BASH_PROBE}' bash "$BASH_HOOK"`)
    expect(out).toContain('@@LOADED')
    expect(out).toContain('@@REDLOG')
  }, 90_000)

  it('interactive bash: loaded', async () => {
    const out = await run(`printf '%s\\n' 'source "$BASH_HOOK"' '${BASH_PROBE.replace(/'/g, `'\\''`)}' | bash --norc -i 2>&1`)
    expect(out).toContain('@@LOADED')
  }, 90_000)
})

const pwsh = requires('pwsh')
const HOOK = path.resolve(__dirname, '..', 'hooks', 'shell-hook.ps1')
const PS_PROBE = `if (Test-Path function:_RedLogDeliver) { '@@LOADED' } else { '@@SKIPPED' }; if (Get-Command redlog -ErrorAction SilentlyContinue) { '@@REDLOG' }`

function ps(args: string[], env: Record<string, string>, stdin: string[] = []): Promise<string> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psnonint-'))
  fs.mkdirSync(path.join(home, '.redlog'), { recursive: true })
  const base: Record<string, string | undefined> = { ...process.env, USERPROFILE: home, HOME: home, REDLOG_SENDER: 'off', ...env }
  if (!('REDLOG_HOOK_NONINTERACTIVE' in env)) delete base.REDLOG_HOOK_NONINTERACTIVE
  const child = spawn('pwsh', args, { env: base as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8') })
  child.stderr.on('data', (d: Buffer) => { out += d.toString('utf8') })
  const closed = new Promise<void>((resolve) => child.on('close', () => resolve()))
  for (const c of stdin) child.stdin.write(`${c}\n`)
  child.stdin.end()
  return closed.then(() => {
    fs.rmSync(home, { recursive: true, force: true })
    return out
  })
}

pwsh.describe('the PowerShell hook loads only in an interactive host', () => {
  pwsh.it('-Command: not loaded', async () => {
    const out = await ps(['-NoLogo', '-NoProfile', '-Command', `. '${HOOK}'; ${PS_PROBE}`], {})
    expect(out).toContain('@@SKIPPED')
    expect(out).not.toContain('@@REDLOG')
  }, 60_000)

  pwsh.it('-File: not loaded', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psfile-'))
    const file = path.join(dir, 'run.ps1')
    fs.writeFileSync(file, `. '${HOOK}'\n${PS_PROBE}\n`)
    try {
      const out = await ps(['-NoLogo', '-NoProfile', '-File', file], {})
      expect(out).toContain('@@SKIPPED')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  pwsh.it('-NonInteractive with -NoExit: not loaded', async () => {
    const out = await ps(['-NoLogo', '-NoProfile', '-NonInteractive', '-NoExit', '-Command', `. '${HOOK}'`], {}, [PS_PROBE, 'exit'])
    expect(out).toContain('@@SKIPPED')
  }, 60_000)

  pwsh.it('-Command with REDLOG_HOOK_NONINTERACTIVE=1: loaded', async () => {
    const out = await ps(['-NoLogo', '-NoProfile', '-Command', `. '${HOOK}'; ${PS_PROBE}`], { REDLOG_HOOK_NONINTERACTIVE: '1' })
    expect(out).toContain('@@LOADED')
    expect(out).toContain('@@REDLOG')
  }, 60_000)

  pwsh.it('-NoExit, commands typed at its prompt: loaded', async () => {
    const out = await ps(['-NoLogo', '-NoProfile', '-NoExit', '-Command', `. '${HOOK}'`], {}, [PS_PROBE, 'exit'])
    expect(out).toContain('@@LOADED')
  }, 60_000)
})
