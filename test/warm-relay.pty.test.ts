import { spawnSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import { findShellTarget, hookPath, relaysLeftBy, runInShell, runZsh, startCollector, type CapturedEvent, type ShellTarget, type ZshReport } from './helpers/zsh-pty'

// #25. Starting a relay was python3 starting, ~60 ms in front of every
// recorded command and up to 50 ms behind it. Each shell now keeps one relay
// ahead (`warm` in hooks/redlog-relay.py). Two things are held here, in zsh and
// in bash, on a real pty:
//
//   1. It is used: after the first prompt no command starts a relay process.
//      Counted by a stand-in for python3, not timed.
//   2. It is only a shortcut. What is recorded is what a relay started on the
//      spot records, and where the warm one cannot serve (killed, or the shell
//      no longer writes to the terminal it was started on) the command is
//      recorded, or not, exactly as it was before.

const zshTarget: ShellTarget | null = findShellTarget()
const bashTarget: ShellTarget = { prefix: [], toShellPath: (p) => p, label: 'local bash' }
const kinds = [
  { name: 'zsh', target: zshTarget, hook: 'shell-zsh-hook.zsh', skip: !zshTarget },
  { name: 'bash', target: bashTarget, hook: 'shell-bash-hook.sh', skip: process.platform === 'win32' }
] as const

const listen = requires('listen')
const pty = requires('pty')

// A stand-in on PATH that logs the relay's mode, one a line, and becomes
// python3. Not a shell function: bash would stay behind it as a process of its
// own, holding the write end of `a | b`, and `$!` would name that process.
const COUNTING = [
  `REAL_PYTHON=$(command -v python3)`,
  `mkdir -p "$HOME/bin"`,
  `printf '%s\\n' '#!/bin/sh' 'case "$1" in *redlog-relay.py) echo "$2" >>"$HOME/modes" ;; esac' "exec '$(command -v python3)' \\"\\$@\\"" >"$HOME/bin/python3"`,
  `chmod +x "$HOME/bin/python3"`,
  `export PATH="$HOME/bin:$PATH"`
]
// The library a python3 runs on, as another `PYTHONHOME`. Double quotes only.
const COPY_STDLIB = [
  'import os, shutil, sys, sysconfig',
  'skip = shutil.ignore_patterns("site-packages", "dist-packages", "test", "tests", "idlelib", "tkinter", "ensurepip", "config-*", "*.a")',
  'for name in {sysconfig.get_path("stdlib"), sysconfig.get_path("platstdlib")}: shutil.copytree(name, os.path.join(sys.argv[1], "lib", "python%d.%d" % sys.version_info[:2]), ignore=skip, dirs_exist_ok=True)'
].join('\n')
// Until the warm relay of this shell is up, so that no case races its start.
const READY = 'i=0; while [ ! -s "$_REDLOG_WARM_CTL/tty" ] && [ $i -lt 500 ]; do sleep 0.01; i=$((i+1)); done; : > "$HOME/modes"'
const MODES = 'sort "$HOME/modes" | uniq -c | tr -s " " | tr "\\n" ";"; echo'

for (const kind of kinds) {
  const describeShell = kind.skip || !pty.ok ? describe.skip : listen.describe
  describeShell(`the relay kept ahead of ${kind.name} (${kind.target?.label ?? 'no shell reachable'})`, () => {
    let collector: Awaited<ReturnType<typeof startCollector>>
    const token = `warm-${kind.name}`
    const reports: ZshReport[] = []
    const tmp = `/tmp/redlog-warm-${kind.name}-${process.pid}-${Date.now()}`

    const run = async (commands: Parameters<typeof runZsh>[1]['commands'], rc: string[] = []): Promise<ZshReport> => {
      const report = await runZsh(kind.target!, {
        shellKind: kind.name,
        rc: [`mkdir -p '${tmp}'`, `export TMPDIR='${tmp}'`, ...COUNTING, ...rc, `source ${hookPath(kind.target!, kind.hook)}`].join('\n'),
        commands,
        redlog: { port: collector.port, token },
        timeoutSeconds: 40
      })
      reports.push(report)
      expect(report.ok, report.error ?? '').toBe(true)
      return report
    }
    const endOf = (command: string): CapturedEvent['data'] => {
      const rows = collector.events.filter((e) => e.data.subtype === 'command_end' && e.data.command === command)
      expect(rows, command).toHaveLength(1)
      return rows[0].data
    }

    beforeAll(async () => { collector = await startCollector(token) })
    afterAll(async () => {
      await collector?.close()
      await runInShell(kind.target!, `rm -rf '${tmp}'`)
    })

    it('starts no relay process for a command, and records each one whole', async () => {
      const big = 'seq 1 2000'
      const report = await run([
        READY,
        ...Array.from({ length: 15 }, (_, i) => `echo out-${i}; echo err-${i} >&2; (exit ${i})`),
        big,
        `printf 'no newline at the end'`,
        MODES
      ])
      const modes = report.steps.at(-1)!.output
      expect(modes, 'a relay was started on the spot').not.toMatch(/\bpty\b/)
      for (let i = 0; i < 15; i++) {
        // The subshell's `exit` used to take the line's output with it in zsh.
        expect(endOf(`echo out-${i}; echo err-${i} >&2; (exit ${i})`)).toMatchObject({
          stdout: `out-${i}\nerr-${i}\n`, stdout_stderr: 'merged', exit_code: i, completeness: 'complete', output_disposition: 'captured'
        })
      }
      const lines = Array.from({ length: 2000 }, (_, i) => `${i + 1}\n`).join('')
      expect(endOf(big)).toMatchObject({ stdout: lines, completeness: 'complete' })
      expect(endOf(`printf 'no newline at the end'`)).toMatchObject({ stdout: 'no newline at the end', completeness: 'complete' })
    }, 120_000)

    it('gives a background job its own command, after the prompt is back', async () => {
      await run([
        READY,
        `sh -c 'sleep 1; echo from-the-job' &`,
        'echo from-the-next',
        'sleep 2'
      ])
      expect(endOf('echo from-the-next')).toMatchObject({ stdout: 'from-the-next\n' })
      const job = collector.events.find((e) => e.data.subtype === 'command_start' && String(e.data.command).includes('from-the-job'))!
      const late = collector.events.filter((e) => e.data.subtype === 'command_output' && e.data.stdout === 'from-the-job\n') // not bash's "Done" notice, which names it
      expect(late).toHaveLength(1)
      expect(late[0].data.command_id).toBe(job.data.command_id)
    }, 120_000)

    it('starts one on the spot when it has been killed, and then has one ahead again', async () => {
      const report = await run([
        READY,
        'sleep 0.3; kill -9 "$_REDLOG_WARM_PID"; sleep 0.5',
        'echo after-the-kill',
        READY,
        'echo ahead-again',
        MODES
      ])
      expect(endOf('echo after-the-kill')).toMatchObject({ stdout: 'after-the-kill\n', completeness: 'complete' })
      expect(endOf('echo ahead-again')).toMatchObject({ stdout: 'ahead-again\n', completeness: 'complete' })
      expect(report.steps.at(-1)!.output).not.toMatch(/\bpty\b/)
    }, 120_000)

    it('is not used once the shell writes somewhere else', async () => {
      const report = await run([
        READY,
        // Not stderr: bash draws its prompt there, and the driver waits for it.
        'exec >>"$HOME/stdout.log"',
        'echo to-the-log; echo to-the-terminal >&2',
        'cat "$HOME/stdout.log" >&2',
        'exec >&2',
        'echo one-terminal-again'
      ])
      // As before the warm relay: two files cannot share one pty (#849), so
      // the command runs on the shell's own and the row says so.
      expect(report.steps[2].output).toBe('to-the-terminal')
      expect(report.steps[3].output).toContain('to-the-log')
      expect(endOf('echo to-the-log; echo to-the-terminal >&2')).toMatchObject({ output_disposition: 'not-captured' })
      expect(endOf('echo one-terminal-again')).toMatchObject({ stdout: 'one-terminal-again\n' })
    }, 120_000)

    it('has the terminal size and the pager of the moment, not of its start', async () => {
      const report = await run([
        READY,
        'stty cols 131 </dev/tty',
        `python3 -c 'import os; print(os.get_terminal_size(1).columns)'`,
        `printf '#!/bin/sh\\necho MY-PAGER "$LATE"; cat\\n' > "$HOME/p.sh"; chmod +x "$HOME/p.sh"; export PAGER="$HOME/p.sh" LATE="set later"`,
        'echo body | $PAGER',
        'echo "$PAGER" | grep -c p.sh'
      ])
      // bash 3.2 redraws the typed line for the width it did not expect.
      expect(report.steps[2].output.split('\n').at(-1)).toBe('131')
      expect(report.steps[4].output).toBe('MY-PAGER set later\nbody')
      expect(endOf('echo body | $PAGER')).toMatchObject({ output_disposition: 'interactive' })
    }, 120_000)

    // The server lives as long as the shell, and a Python upgrade removes the
    // standard library it was started from (#495, second review). A relay that
    // imported something after that died in the middle of a command: the screen
    // stopped, and the row was empty. A copy of the library stands in for it.
    for (const late of [
      { name: 'more than is kept inline', line: 'seq 1 20000', last: '20000', body: Array.from({ length: 20000 }, (_, i) => `${i + 1}\n`).join('') },
      { name: 'output that goes on for more than a second', line: 'echo early; sleep 1.5; echo late; sleep 0.3; echo end', last: 'end', body: 'early\nlate\nend\n' }
    ]) {
      it(`loses nothing when Python is removed under it: ${late.name}`, async () => {
        collector.events.length = 0
        const during = `rm -rf "$HOME/py"; ${late.line}`
        const report = await run([READY, during, late.line, READY, 'echo ahead-of-the-new-python', MODES], [
          // Only while the copy is there; after that, the machine's own.
          `printf '%s\\n' '#!/bin/sh' 'case "$1" in *redlog-relay.py) echo "$2" >>"$HOME/modes"; [ -d "$HOME/py" ] && export PYTHONHOME="$HOME/py" ;; esac' "exec '$REAL_PYTHON' \\"\\$@\\"" >"$HOME/bin/python3"`,
          `"$REAL_PYTHON" -c '${COPY_STDLIB}' "$HOME/py"`
        ])
        for (const [step, command] of [[1, during], [2, late.line]] as const) {
          const shown = report.steps[step].output
          expect(shown.split('\n').at(-1), `the screen after ${command}`).toBe(late.last)
          const rows = collector.events.filter((e) => e.data.subtype === 'command_end' && e.data.command === command)
          expect(rows, command).toHaveLength(1)
          const streamed = collector.events
            .filter((e) => e.data.subtype === 'command_output' && e.data.command_id === rows[0].data.command_id)
            .sort((a, b) => Number(a.data.seq) - Number(b.data.seq))
          const body = streamed.map((e) => String(e.data.stdout ?? '')).join('') + String(rows[0].data.stdout ?? '')
          expect(body.length, `the record of ${command}`).toBe(late.body.length)
          expect(body).toBe(late.body)
          expect(streamed.at(-1)?.data).toMatchObject({ final: true, dropped_bytes: 0 })
        }
        expect(endOf('echo ahead-of-the-new-python')).toMatchObject({ stdout: 'ahead-of-the-new-python\n' })
        // Emptied by the second READY: the server was started again, and used.
        expect(report.steps.at(-1)!.output).not.toMatch(/\bpty\b/)
      }, 120_000)
    }

    it('makes its directory again when a cleaner took it, and does not use one somebody else put there', async () => {
      // The command that does it has relay n; the one that waits is n + 1.
      const next = 'sleep 0.3; for d in "${_REDLOG_WARM_CTL%.ctl}".[0-9]*; do n="$d"; done; rm -rf "$n"'
      const report = await run([
        READY,
        next,
        'echo after-the-cleaner',
        MODES,
        READY,
        `${next}; mkdir "$HOME/theirs"; ln -s "$HOME/theirs" "$n"`,
        'echo not-into-theirs',
        'ls "$HOME/theirs" | wc -l | tr -d " "'
      ])
      expect(endOf('echo after-the-cleaner')).toMatchObject({ stdout: 'after-the-cleaner\n', completeness: 'complete' })
      expect(report.steps[3].output).not.toMatch(/\bpty\b/)
      expect(endOf('echo not-into-theirs')).toMatchObject({ stdout: 'not-into-theirs\n', completeness: 'complete' })
      expect(report.steps.at(-1)!.output).toBe('0')
    }, 120_000)

    it('leaves no process and no directory behind, whether the shell exits or is killed', async () => {
      // The terminal closed on a running command, and the same with a shell
      // that outlives the hangup and is then killed outright: no exit trap.
      for (const hangup of ['sleep 30', `trap '' HUP; (sleep 1; kill -9 $$) & sleep 3`]) {
        const report = await run([READY, { hangup }])
        if (hangup !== 'sleep 30') expect(report.steps.at(-1)!.output).toBe('signal 9')
      }
      // Somebody stopped the server: the shell continues it as it exits.
      await run([READY, 'kill -STOP "$_REDLOG_WARM_PID"', { hangup: 'sleep 30' }])
      expect(await relaysLeftBy(kind.target!, reports)).toEqual([])
      const left = await runInShell(kind.target!, `i=0; while ls '${tmp}' | grep -q '[.]ctl$' && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done; ls '${tmp}' | grep '[.]ctl$'; true`)
      expect(left.stdout).toBe('')
    }, 120_000)
  })
}

// A shell that has exited stays in the process table until its parent reaps
// it, and `kill -0` answers for it until then. The server kept looping on a
// descriptor that stays readable, at full CPU. Found in review of #495 on macOS.
const UNREAPED = String.raw`
import os, subprocess, sys, tempfile, time
ctl = os.path.join(tempfile.mkdtemp(prefix='redlog-unreaped-'), 'redlog-relay.1.ctl')
master, slave = os.openpty()
owner = subprocess.Popen(['cat'], stdin=subprocess.PIPE)
def stdio():
    os.dup2(slave, 1)
    os.dup2(slave, 3)
server = subprocess.Popen([sys.executable, 'hooks/redlog-relay.py', 'warm', '--ctl', ctl, '--err-fd', '3',
                           '--owner', str(owner.pid), '--source', 'auto-relay', '--captured-by', 'auto-relay',
                           '--home', os.path.dirname(ctl)],
                          stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=False, preexec_fn=stdio)
def until(check, seconds):
    end = time.monotonic() + seconds
    while not check() and time.monotonic() < end:
        time.sleep(0.02)
    return check()
try:
    up = until(lambda: os.path.exists(os.path.join(ctl, 'tty')), 15)
    os.close(owner.stdin.fileno())
    def unreaped():
        state = subprocess.run(['ps', '-o', 'stat=', '-p', str(owner.pid)], capture_output=True, text=True).stdout
        return state.strip().startswith('Z')
    zombie = until(unreaped, 5)
    ended = until(lambda: server.poll() is not None, 5)
    still = unreaped()
    print('up=%s zombie=%s ended=%s still-unreaped=%s ctl-left=%s' % (up, zombie, ended, still, os.path.exists(ctl)))
finally:
    if server.poll() is None:
        server.kill()
    owner.wait()
    server.wait()
`
describe.skipIf(process.platform === 'win32' || !pty.ok)('the server of the relays kept ahead', () => {
  it('ends with its shell, also where nobody has reaped the shell', () => {
    const run = spawnSync('python3', ['-c', UNREAPED], { encoding: 'utf8', timeout: 40_000 })
    expect(run.stdout.trim(), run.stderr).toBe('up=True zombie=True ended=True still-unreaped=True ctl-left=False')
  }, 60_000)
})
