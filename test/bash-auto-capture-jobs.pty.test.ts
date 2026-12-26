import { spawnSync } from 'node:child_process'
import { describe, it, expect } from 'vitest'
import { requires } from './helpers/requires'
import { runZsh, startCollector, hookPath, SPOOLED_ENDS_RC, SPOOLED_ENDS_COMMAND, spooledEnds, type CapturedEvent, type ShellTarget } from './helpers/zsh-pty'

// Split from bash-auto-capture.pty.test.ts so that a worker runs it beside
// the other parts instead of after them: the operator's jobs, `$!` and shell state (#851, #852).
// The adapter and the harness are the same; see that file's header.

const target: ShellTarget = { prefix: [], toShellPath: (p) => p, label: 'local bash' }
const listen = requires('listen')
const describeShell = process.platform === 'win32' ? describe.skip : listen.describe

// #851. The relay is started before every relayed command. It was a background
// job of the shell (`&`, then disowned), and a shell sets `$!` for every
// background job it starts and offers no way to put it back: on the line after
// `sleep 20 &`, `$!` was the relay of that line, and `kill $!` / `wait $!`
// acted on the recorder instead of the operator's job. It is started from a
// command substitution now, which is not the shell's job at all.
/** What a relayed line printed, where its record keeps it. A line that has
 *  printed and is still running after a second (or past 16 KiB) has its
 *  output sent as `command_output` rows with its command_id, and its
 *  `command_end` says `output_streamed` and holds no `stdout`
 *  (redlog-relay.py, ForegroundOutput). The interrupted loops below take that
 *  long on a loaded runner. The rows can arrive after the end, so they are
 *  waited for until the final one, or 10 s. */
async function printedBy(events: CapturedEvent[], end: Record<string, unknown>): Promise<string> {
  if (end.output_streamed !== true) return String(end.stdout)
  const rows = (): Record<string, unknown>[] => events
    .filter((e) => e.data.subtype === 'command_output' && e.data.command_id === end.command_id)
    .map((e) => e.data)
  const deadline = Date.now() + 10_000
  while (!rows().some((o) => o.final === true) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25))
  return rows().sort((a, b) => Number(a.seq) - Number(b.seq)).map((o) => String(o.stdout ?? '')).join('')
}

describeShell(`the operator's $! and jobs are their own (${target.label})`, () => {
  it('$! on the next line is the job the operator started, and kill and wait act on it', async () => {
    const collector = await startCollector('bang-851')
    try {
      const run = await runZsh(target, {
        shellKind: 'bash',
        rc: `source ${hookPath(target, 'shell-bash-hook.sh')}`,
        commands: [
          'sleep 30 &',
          // Its own line: the relay for THIS line is started before it runs.
          'echo "bang=$! child=$(pgrep -P $$ -x sleep)"',
          'echo "jobs=$(jobs -r | grep -c sleep)"',
          // A space after each `$!`: in an interactive bash, `!;` and `!"` are
          // history expansions.
          'kill $! ; wait $! ; echo "waited=$?"',
          'echo "left=$(pgrep -P $$ -x sleep | wc -l | tr -d " ")"'
        ],
        redlog: { port: collector.port, token: 'bang-851' },
        timeoutSeconds: 30
      })
      expect(run.ok, run.error).toBe(true)
      const pids = /bang=(\d+) child=(\d+)/.exec(run.steps[1].output)
      expect(pids, run.steps[1].output).toBeTruthy()
      expect(pids![1], 'the relay took $!').toBe(pids![2])
      expect(run.steps[2].output).toContain('jobs=1')
      // 128 + SIGTERM: `wait` reported the job that was killed.
      expect(run.steps[3].output).toContain('waited=143')
      expect(run.steps[4].output).toContain('left=0')
      // And the lines were still recorded, with their output.
      const end = collector.events.find((e) => e.data.subtype === 'command_end' && String(e.data.command).startsWith('echo "bang='))
      expect(String(end?.data.stdout)).toContain('bang=')
    } finally {
      await collector.close()
    }
  }, 120_000)

  // The relay is no longer in a process group of its own by the shell's doing,
  // so it makes one itself: a Ctrl-C at a loop the SHELL is running goes to
  // the shell's group, and must not take the recorder with it.
  //
  // Bash 5 itself can lose that Ctrl-C. A SIGINT that lands while a DEBUG
  // trap runs is sometimes dropped, and the loop goes on; the next one is
  // acted on. Bare bash in a PTY, no hook, `trap : DEBUG`, a Ctrl-C at a
  // random point of `while :; do :; done`: 5.2.37 kept looping 9 and 11
  // times in 200, and every time a second Ctrl-C ended the loop. With no
  // trap, and on 3.2.57, 0 in 200. A builtin loop spends most of its time in
  // the trap, so this case met it about once in a few dozen CI runs ("no
  // prompt after raw '\x03'", the shell still running, state R). The keyboard
  // case sends a second Ctrl-C, as an operator would; the case after it puts
  // the same signal on the group from inside the loop, outside the trap,
  // which bash never drops.
  it('a Ctrl-C at a loop the shell itself runs does not take the relay with it', async () => {
    const collector = await startCollector('bang-851')
    try {
      const run = await runZsh(target, {
        shellKind: 'bash',
        rc: `source ${hookPath(target, 'shell-bash-hook.sh')}`,
        commands: [
          // The text waited for is not in the line as typed, only in what it
          // prints: a Ctrl-C sent on the line's own echo would reach the line
          // editor, before anything ran.
          { line: 'echo loop-$((1+1))-started; while :; do :; done', until: 'loop-2-started', timeout: 20 },
          { raw: '\u0003', resendEvery: 3 },
          'echo after-interrupt'
        ],
        redlog: { port: collector.port, token: 'bang-851' },
        timeoutSeconds: 30
      })
      expect(run.ok, run.error).toBe(true)
      expect(run.steps[run.steps.length - 1].output).toContain('after-interrupt')
      const ends = collector.events.filter((e) => e.data.subtype === 'command_end')
      const interrupted = ends.find((e) => String(e.data.command).startsWith('echo loop-'))
      expect(interrupted, 'no command_end for the interrupted line').toBeTruthy()
      // What it printed before the Ctrl-C was held by a relay that was still there.
      expect(await printedBy(collector.events, interrupted!.data)).toContain('loop-2-started')
      const after = ends.find((e) => e.data.command === 'echo after-interrupt')
      // #942. Everything the collector got for the lines named, so a failure
      // here says which kind it is: a `not-captured` end with a `native` start
      // is a line the DEBUG trap never saw (`_redlog_record_untraced_line`
      // wrote both rows at the prompt), an empty `stdout` is a relay that was
      // started and saw nothing.
      const saidFor = (lines: RegExp): string => JSON.stringify(collector.events
        .filter((e) => lines.test(String(e.data.command ?? '')) || e.data.subtype === 'command_boundary')
        .map((e) => {
          const { stdout, ...rest } = e.data as Record<string, unknown>
          return { ...rest, ...(stdout === undefined ? {} : { stdout: String(stdout).slice(0, 80) }) }
        }))
      const said = saidFor(/loop-|after-interrupt/)
      expect(after?.data, said).toMatchObject({ stdout: 'after-interrupt\n', exit_code: 0 })

      // The same interrupt, put where it does the damage. The Ctrl-C above
      // lands at a random point of the loop; bash 3.2 loses its DEBUG trap
      // only when it lands while the trap's own string is finishing (3 of 20
      // in a bare bash 3.2.57), which is why this case failed about one run in
      // ten and only on macOS. Here the trap sends the signal itself, as its
      // last act before bash checks for one: the trap is the hook's own
      // chained form (`_redlog_trap_plan`), with a stand-in for the other
      // tool's trap in front, and the stand-in is switched on by the line it
      // interrupts, so that it fires at the prompt's top level and not inside
      // the prompt command. On bash 3.2 without `_redlog_revive_debug_trap`
      // the line after it is `not-captured`, every time.
      const cutLine = 'REDLOG_942=redlog_942; :'
      const tail = await runZsh(target, {
        shellKind: 'bash',
        rc: `source ${hookPath(target, 'shell-bash-hook.sh')}`,
        commands: [
          'redlog_942() { REDLOG_942=; kill -INT $$; }',
          'trap $\'$REDLOG_942\\n_redlog_debug_trap "$?" "$_"\' DEBUG',
          cutLine,
          'echo after-trap-interrupt'
        ],
        redlog: { port: collector.port, token: 'bang-851' },
        timeoutSeconds: 30
      })
      expect(tail.ok, tail.error).toBe(true)
      const saidTail = saidFor(/REDLOG_942|after-trap-interrupt/)
      const tailEnds = collector.events.filter((e) => e.data.subtype === 'command_end')
      // The stand-in did interrupt its line; if it had not, the next
      // assertion would pass without the fix.
      const cut = tailEnds.find((e) => e.data.command === cutLine)
      expect(cut, saidTail).toBeTruthy()
      expect(cut!.data.exit_code, saidTail).not.toBe(0)
      const afterTail = tailEnds.find((e) => e.data.command === 'echo after-trap-interrupt')
      expect(afterTail?.data, saidTail).toMatchObject({ stdout: 'after-trap-interrupt\n', exit_code: 0 })
    } finally {
      await collector.close()
    }
  }, 120_000)

  it('a SIGINT to the shell\'s whole process group does not take the relay with it', async () => {
    const collector = await startCollector('bang-851')
    try {
      // What a terminal does on Ctrl-C, sent by the loop itself from a
      // builtin: it is acted on as `kill` returns, never inside the trap.
      // `-$$`: an interactive shell leads its own process group.
      const line = 'echo group-$((1+1))-started; i=0; while :; do (( ++i < 2000 )) || kill -INT -$$; done'
      const run = await runZsh(target, {
        shellKind: 'bash',
        rc: `source ${hookPath(target, 'shell-bash-hook.sh')}`,
        commands: [line, 'echo after-group-interrupt'],
        redlog: { port: collector.port, token: 'bang-851' },
        timeoutSeconds: 30
      })
      expect(run.ok, run.error).toBe(true)
      const ends = collector.events.filter((e) => e.data.subtype === 'command_end')
      const cut = ends.find((e) => e.data.command === line)
      expect(cut, JSON.stringify(ends.map((e) => e.data.command))).toBeTruthy()
      expect(cut!.data.exit_code).not.toBe(0)
      // The relay that held the line's output was still there to send it.
      expect(await printedBy(collector.events, cut!.data)).toContain('group-2-started')
      const after = ends.find((e) => e.data.command === 'echo after-group-interrupt')
      expect(after?.data).toMatchObject({ stdout: 'after-group-interrupt\n', exit_code: 0 })
    } finally {
      await collector.close()
    }
  }, 120_000)
})

// These checks compare shell behaviour on every Bash. Where the system
// interpreter is 3.2, pin it explicitly even if PATH prefers a newer one.
const systemBash32 = process.platform !== 'win32'
  && spawnSync('/bin/bash', ['-c', '(( BASH_VERSINFO[0] == 3 && BASH_VERSINFO[1] == 2 ))']).status === 0
const describePty = process.platform === 'win32' ? describe.skip : requires('pty').describe

describePty('Bash shell state with automatic capture (#852)', () => {
  async function compare(commands: string[]) {
    const shell = { shellKind: 'bash' as const, shell: systemBash32 ? '/bin/bash' : undefined }
    const control = await runZsh(target, { ...shell, commands })
    expect(control.ok, control.error).toBe(true)
    // An enrolled project with no listener on TCP port 0. The real relay
    // records output and the sender spools it, without needing a mock server.
    const hooked = await runZsh(target, {
      ...shell,
      rc: `source "${hookPath(target, 'shell-bash-hook.sh')}"
${SPOOLED_ENDS_RC}`,
      commands: [...commands, SPOOLED_ENDS_COMMAND],
      redlog: { port: 0, token: 'shell-state-852' },
      totalTimeoutSeconds: 40
    })
    expect(hooked.ok, hooked.error).toBe(true)
    return { control, hooked, ends: spooledEnds(hooked.steps[commands.length].output) }
  }

  it('keeps PIPESTATUS on the same line and across input lines', async () => {
    const pipeline = 'false | true | (exit 3); echo "${PIPESTATUS[@]}"'
    const readStatuses = 'echo "${PIPESTATUS[@]}"'
    const barePipeline = 'false | true | (exit 3)'
    const { control, hooked, ends } = await compare([pipeline, readStatuses, barePipeline, readStatuses])
    expect(control.steps[0].output).toBe('1 0 3')
    // The last command on that line was the successful echo.
    expect(control.steps[1].output).toBe('0')
    expect(control.steps[3].output).toBe('1 0 3')
    expect([0, 1, 3].map((i) => hooked.steps[i].output))
      .toEqual([0, 1, 3].map((i) => control.steps[i].output))
    expect(ends.find((end) => end.command === pipeline))
      .toMatchObject({ exit_code: 0, stdout_tail: '1 0 3\n' })
    expect(ends.find((end) => end.command === barePipeline)?.exit_code).toBe(3)
  }, 60_000)

  it('keeps the previous command’s last argument in $_', async () => {
    const printLastArg = 'echo "$_"'
    const { control, hooked, ends } = await compare(['echo one two', printLastArg])
    expect(control.steps[1].output).toBe('two')
    expect(hooked.steps[1].output).toBe(control.steps[1].output)
    expect(ends.find((end) => end.command === printLastArg))
      .toMatchObject({ exit_code: 0, stdout_tail: 'two\n' })
  }, 60_000)

  it('assigns the first job number to the operator and lists only that job', async () => {
    const { control, hooked, ends } = await compare([
      'sleep 30 &', 'jobs', 'kill $! ; wait $! ; echo "waited=$?"'
    ])
    expect(control.steps[0].output).toMatch(/^\[1\] \d+$/)
    expect(hooked.steps[0].output).toMatch(/^\[1\] \d+$/)
    expect(control.steps[1].output).toMatch(/^\[1\]\+\s+Running\s+sleep 30 &$/)
    expect(hooked.steps[1].output).toBe(control.steps[1].output)
    expect(hooked.steps[2].output).toContain('waited=143')
    expect(hooked.transcript).not.toMatch(/^\s*\[\d+\].*\bDone\b/m)
    expect(ends.find((end) => end.command === 'jobs'))
      .toMatchObject({ exit_code: 0, stdout_tail: '     sleep 30 &\n' })
  }, 60_000)
})
