import { expectExecShell, expectNestedShells, runHookedShell } from './helpers/nested-shells'
import { spawnSync } from 'node:child_process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import { runZsh, startCollector, hookPath, SPOOLED_ENDS_RC, SPOOLED_ENDS_COMMAND, spooledEnds, type ShellTarget, type CapturedEvent } from './helpers/zsh-pty'
import { bashCanChainDebugTrap } from './helpers/bash-trap-chain'

// The bash adapter recorded the command and its exit status, and nothing the
// command printed: output needed `redlog-run`, a prefix nobody remembers
// mid-engagement. HTTP is recorded whole without being asked; a shell is the
// same kind of evidence and was not. This is the zsh adapter's promise made by
// bash — through the DEBUG trap, since bash has no `preexec` — and it is
// checked the same way: a real interactive bash on a pty, because the trap and
// PROMPT_COMMAND behave differently when stdin is a pipe.
//
// macOS ships bash 3.2, which has no `exec {fd}>&1`, no `$EPOCHREALTIME` and no
// associative arrays. The adapter has to work there, so that is what this runs
// on whenever it is what the machine has.

const target: ShellTarget = { prefix: [], toShellPath: (p) => p, label: 'local bash' }
const listen = requires('listen')
const describeShell = process.platform === 'win32' ? describe.skip : listen.describe

const events = (all: CapturedEvent[], subtype: string, match: string): CapturedEvent[] =>
  all.filter((e) => e.agentType === 'shell'
    && e.data.subtype === subtype
    && String(e.data.command ?? '').includes(match))

describeShell(`auto capture in an enrolled bash (${target.label})`, () => {
  let collector: Awaited<ReturnType<typeof startCollector>>
  let report: Awaited<ReturnType<typeof runZsh>>
  const token = 'bash-auto-capture-token'

  beforeAll(async () => {
    collector = await startCollector(token)
    report = await runZsh(target, {
      shellKind: 'bash',
      rc: `export PAGER=less\nsource ${hookPath(target, 'shell-bash-hook.sh')}`,
      commands: [
        'cd /tmp',
        'echo auto-captured-output',
        "sh -c 'exit 3'",
        'echo status=$?',
        'echo to-stdout; echo to-stderr >&2',
        'echo piped-line | cat',
        'echo into-file > "$HOME/out.txt"',
        'echo "pager=$PAGER"',
        'ls /nonexistent-redlog-dir'
      ],
      redlog: { port: collector.port, token },
      timeoutSeconds: 40
    })
  }, 300_000)
  afterAll(async () => { await collector?.close() })

  it('records a plain command with its output, status and cwd', () => {
    expect(report.ok, report.error).toBe(true)
    // The operator still sees their own output.
    expect(report.steps[1].output).toContain('auto-captured-output')

    const start = events(collector.events, 'command_start', 'auto-captured-output')[0]
    const end = events(collector.events, 'command_end', 'auto-captured-output')[0]
    expect(start, 'no command_start').toBeTruthy()
    expect(end, 'no command_end').toBeTruthy()
    expect(start.data.command_id).toBeTruthy()
    expect(end.data.command_id).toBe(start.data.command_id)
    expect(start.data.source).toBe('auto-relay')
    expect(start.data.class).toBe('relayed')
    expect(end.data.stdout).toContain('auto-captured-output')
    expect(end.data.exit_code).toBe(0)
    expect(String(end.data.cwd)).toBe('/tmp')
    expect(end.data).toMatchObject({ completeness: 'complete', output_disposition: 'captured' })
  })

  it('reports the command’s own exit status, to the record and to the shell', () => {
    const failed = events(collector.events, 'command_end', "sh -c 'exit 3'")[0]
    expect(failed?.data.exit_code).toBe(3)
    // `$?` at the next prompt is what the operator's own `&&` depends on.
    const next = events(collector.events, 'command_end', 'status=$?')[0]
    expect(next?.data.stdout, 'the relay changed the previous status').toContain('status=3')
  })

  it('records stdout and stderr as one marked stream, in the order written (#849)', () => {
    const end = events(collector.events, 'command_end', 'to-stderr')[0]
    expect(end?.data.stdout).toBe('to-stdout\nto-stderr\n')
    expect(end?.data.stdout_stderr).toBe('merged')
    expect(Object.keys(end?.data ?? {}).filter((k) => k.startsWith('stderr'))).toEqual([])
  })

  it('records the output of a command that failed, with its status', () => {
    const end = events(collector.events, 'command_end', 'ls /nonexistent-redlog-dir')[0]
    expect(end?.data.exit_code).not.toBe(0)
    // The diagnostic is in the merged stream: there is no stderr field.
    expect(String(end?.data.stdout)).toMatch(/nonexistent-redlog-dir/)
    expect(end?.data.stdout_stderr).toBe('merged')
  })

  it('records the last stage of a pipeline and still shows it', () => {
    expect(report.steps[5].output).toContain('piped-line')
    const end = events(collector.events, 'command_end', 'piped-line')[0]
    expect(end?.data.stdout).toContain('piped-line')
  })

  it('does not relay a command whose stdout the operator already redirected', () => {
    const end = events(collector.events, 'command_end', 'into-file')[0]
    expect(end?.data).toMatchObject({ output_disposition: 'redirected', completeness: 'metadata-only' })
  })

  it('points the pagers at the relay\'s script for the command', () => {
    // One word, a path: `cmd | ${PAGER:-less}` typed at the prompt keeps
    // working. Not `cat` (no script was written) and not `less` (not set).
    const during = events(collector.events, 'command_end', 'pager=')[0]
    expect(during?.data.stdout).toMatch(/pager=\S+\/pager-PAGER\n/)
    expect(report.steps[7].output).toMatch(/pager=\S+\/pager-PAGER/)
  })
})

// bash-preexec, starship and atuin keep their hook in the DEBUG trap, and
// loading this adapter used to replace it. Here the other tool's trap writes
// to a file rather than to the terminal, so a recording that included its
// output would show up as a stdout that is not the command's.
// Skipped where this bash cannot chain (test/helpers/bash-trap-chain.ts): there
// the hook installs its own trap once and leaves the other tool's alone.
const describeChain = process.platform === 'win32' || !bashCanChainDebugTrap ? describe.skip : listen.describe
describeChain(`bash auto capture beside another tool's DEBUG trap (${target.label})`, () => {
  let collector: Awaited<ReturnType<typeof startCollector>>
  const token = 'bash-chain-token'
  beforeAll(async () => { collector = await startCollector(token) })
  afterAll(async () => { await collector?.close() })

  it('keeps that trap running and still records the command with its output, once', async () => {
    const report = await runZsh(target, {
      shellKind: 'bash',
      rc: `trap 'printf "%s\\n" "$BASH_COMMAND" >> "$HOME/prior-trap.log"' DEBUG\nsource ${hookPath(target, 'shell-bash-hook.sh')}`,
      commands: ['echo chained-output', 'grep -c "^echo chained-output$" "$HOME/prior-trap.log"'],
      redlog: { port: collector.port, token },
      timeoutSeconds: 30
    })
    expect(report.ok, report.error).toBe(true)
    // Their trap ran for the command, once.
    expect(report.steps[1].output.trim()).toMatch(/(^|\s)1$/)
    expect(events(collector.events, 'command_start', 'chained-output').filter((e) => e.data.command === 'echo chained-output')).toHaveLength(1)
    const end = events(collector.events, 'command_end', 'chained-output').find((e) => e.data.command === 'echo chained-output')
    expect(end?.data).toMatchObject({ completeness: 'complete', output_disposition: 'captured' })
    expect(String(end?.data.stdout).trim()).toBe('chained-output')
  })
})

describeShell(`bash auto capture degrades instead of wedging (${target.label})`, () => {
  let collector: Awaited<ReturnType<typeof startCollector>>
  const token = 'bash-degrade-token'
  beforeAll(async () => { collector = await startCollector(token) })
  afterAll(async () => { await collector?.close() })

  it('runs the command unrecorded when descriptor 8 is already the operator’s', async () => {
    const report = await runZsh(target, {
      shellKind: 'bash',
      rc: `exec 8>/dev/null\nsource ${hookPath(target, 'shell-bash-hook.sh')}`,
      commands: ['echo still-visible', 'echo second'],
      redlog: { port: collector.port, token },
      timeoutSeconds: 30
    })
    expect(report.ok, report.error).toBe(true)
    expect(report.steps[0].output).toContain('still-visible')
    expect(report.steps[1].output).toContain('second')
    const end = events(collector.events, 'command_end', 'still-visible')[0]
    expect(end?.data.output_disposition).toBe('not-captured')
    // And the operator's descriptor was not closed under them.
    const probe = await runZsh(target, {
      shellKind: 'bash',
      rc: `exec 8>/dev/null\nsource ${hookPath(target, 'shell-bash-hook.sh')}`,
      commands: ['echo x', '{ : >&8; } 2>/dev/null && echo fd8-open || echo fd8-closed'],
      redlog: { port: collector.port, token },
      timeoutSeconds: 30
    })
    expect(probe.steps[1].output).toContain('fd8-open')
  }, 120_000)
})

describeShell(`bash auto capture when the relay cannot help (${target.label})`, () => {
  let collector: Awaited<ReturnType<typeof startCollector>>
  const token = 'bash-relay-fail-token'
  beforeAll(async () => { collector = await startCollector(token) })
  afterAll(async () => { await collector?.close() })

  it('keeps the terminal usable when the relay dies before it hands over the ptys', async () => {
    // A relay that exits at once never writes `pts`. The shell waits its five
    // seconds, restores its descriptors and runs the command unrecorded; what
    // it must not do is leave stdout pointing at nothing.
    const report = await runZsh(target, {
      shellKind: 'bash',
      // Classify must still say `relayed`, or the relay is never started and
      // nothing is tested; only the `pty` hand-over fails.
      rc: [
        `cat > $HOME/relay-stub.py <<'EOF'`,
        `import sys`,
        `sys.stdout.write('relayed') if sys.argv[1] == 'classify' else sys.exit(1)`,
        `EOF`,
        `source ${hookPath(target, 'shell-bash-hook.sh')}`,
        `_REDLOG_RELAY=$HOME/relay-stub.py`
      ].join('\n'),
      commands: ['echo still-here', 'echo and-again', 'echo status=$?'],
      redlog: { port: collector.port, token },
      timeoutSeconds: 40
    })
    expect(report.ok, report.error).toBe(true)
    expect(report.steps[0].output).toContain('still-here')
    expect(report.steps[1].output).toContain('and-again')
    expect(report.steps[2].output).toContain('status=0')
    const end = events(collector.events, 'command_end', 'still-here')[0]
    expect(end?.data.output_disposition).toBe('not-captured')
  }, 180_000)

  it('returns the prompt after a backgrounded command, and the next command is recorded', async () => {
    // Known cost, shared with the zsh adapter: a background job still holds the
    // relay's ptys, so the prompt waits out the relay's drain timeout. What is
    // asserted is that it does come back and that nothing after it is lost.
    const report = await runZsh(target, {
      shellKind: 'bash',
      rc: `source ${hookPath(target, 'shell-bash-hook.sh')}`,
      commands: ['sleep 2 &', 'echo after-background'],
      redlog: { port: collector.port, token },
      timeoutSeconds: 40
    })
    expect(report.ok, report.error).toBe(true)
    expect(report.steps[1].output).toContain('after-background')
    expect(events(collector.events, 'command_end', 'after-background')[0]?.data.stdout)
      .toContain('after-background')
  }, 180_000)
})

// #296. `pty` is the class's policy; bash has no PTY wrapper, so a pty-class
// program runs on the shell's own terminal and is recorded as metadata only.
// The row said `class: pty` and nothing else, which read as "PTY-recorded" —
// the zsh adapter already says otherwise for the one case where it also runs
// native (`existing-shell-function`), and bash does the same for all of them.
describeShell(`a pty-class command in bash is marked as not PTY-recorded (${target.label})`, () => {
  let collector: Awaited<ReturnType<typeof startCollector>>
  let report: Awaited<ReturnType<typeof runZsh>>
  const token = 'bash-pty-class-token'

  beforeAll(async () => {
    collector = await startCollector(token)
    report = await runZsh(target, {
      shellKind: 'bash',
      // A stand-in named for a default pty-class program, so the test does not
      // depend on socat being installed.
      rc: [
        'mkdir -p $HOME/bin',
        `printf '#!/bin/sh\necho fake-socat-ran\n' > $HOME/bin/socat`,
        'chmod +x $HOME/bin/socat',
        'export PATH=$HOME/bin:$PATH',
        `source ${hookPath(target, 'shell-bash-hook.sh')}`
      ].join('\n'),
      commands: ['socat pty-probe', 'stty size', 'echo plain-probe'],
      redlog: { port: collector.port, token },
      timeoutSeconds: 40
    })
  }, 300_000)
  afterAll(async () => { await collector?.close() })

  it('keeps class pty and says on both rows that it ran native, and why', () => {
    expect(report.ok, report.error).toBe(true)
    expect(report.steps[0].output).toContain('fake-socat-ran')
    const start = events(collector.events, 'command_start', 'socat pty-probe')[0]
    const end = events(collector.events, 'command_end', 'socat pty-probe')[0]
    expect(start, 'no command_start').toBeTruthy()
    expect(end, 'no command_end').toBeTruthy()
    // The policy is unchanged; the fields say what actually happened.
    expect(start.data.class).toBe('pty')
    for (const e of [start, end]) {
      expect(e.data).toMatchObject({ capture_mode: 'native', capture_reason: 'no-pty-wrapper' })
      expect(e.data.source).not.toBe('auto-pty')
    }
    expect(end.data).toMatchObject({ completeness: 'metadata-only', output_disposition: 'interactive' })
  })

  it('says nothing about capture on a relayed or a native command', () => {
    for (const probe of ['stty size', 'echo plain-probe']) {
      for (const subtype of ['command_start', 'command_end']) {
        const e = events(collector.events, subtype, probe)[0]
        expect(e, `no ${subtype} for ${probe}`).toBeTruthy()
        expect(e.data.capture_mode).toBeUndefined()
        expect(e.data.capture_reason).toBeUndefined()
      }
    }
  })
})

// #850, the half bash 3.2 can show (it has no `|&`): a pager in a later command
// of the line was relayed, because the line was classified by its first word.
// Its stderr was then a pty nobody types into, and `q` went nowhere.
describeShell(`a pager in a later command of the line can be left (${target.label})`, () => {
  it('draws, leaves on q, and the next command runs', async () => {
    const collector = await startCollector('pager-850')
    const line = 'cd /tmp; less $HOME/f300.txt'
    try {
      const run = await runZsh(target, {
        shellKind: 'bash',
        rc: `seq 1 300 > $HOME/f300.txt\nexport LESS=\nsource ${hookPath(target, 'shell-bash-hook.sh')}`,
        commands: [
          // The pager has drawn its first screen: line 12 is on it.
          { line, until: '12', timeout: 20 },
          // Returns when the prompt is back.
          { raw: 'q' },
          'echo after-pager'
        ],
        redlog: { port: collector.port, token: 'pager-850' },
        timeoutSeconds: 20
      })
      expect(run.ok, run.error).toBe(true)
      expect(run.steps[run.steps.length - 1].output).toContain('after-pager')
      const start = collector.events.find((e) => e.data.subtype === 'command_start' && e.data.command === line)
      expect(start?.data.class, 'the line was relayed').toBe('native')
    } finally {
      await collector.close()
    }
  }, 120_000)
})

// #851. The relay is started before every relayed command. It was a background
// job of the shell (`&`, then disowned), and a shell sets `$!` for every
// background job it starts and offers no way to put it back: on the line after
// `sleep 20 &`, `$!` was the relay of that line, and `kill $!` / `wait $!`
// acted on the recorder instead of the operator's job. It is started from a
// command substitution now, which is not the shell's job at all.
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
          { raw: '\u0003' },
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
      expect(String(interrupted!.data.stdout)).toContain('loop-2-started')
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
})

const nestedPty = process.platform === 'win32' ? it.skip :
  requires('pty').ok && requires('zsh').ok ? it : it.skip

nestedPty.each([
  ['bash', 'zsh', 'bash'],
  ['bash', 'bash', 'bash']
] as const)('keeps three nested shells usable, with separate records (%s → %s → %s)', async (a, b, c) => {
  await expectNestedShells(target!, [a, b, c])
}, 110_000)
// #849: one pty serves a shell whose stdout and stderr are the same terminal.
// When the operator has pointed one of them elsewhere, merging would send it
// to the wrong place and into the record, so the relay declines the command:
// it runs on the shell's own descriptors, and the record says `not-captured`.
// Bash draws its prompt on stderr, so here it is stdout that is sent away.
nestedPty('leaves a command alone when the shell\'s stdout is not its terminal, and says not-captured (#849)', async () => {
  const line = 'echo out-x; echo err-x >&2'
  const run = await runHookedShell(target, 'bash', [
    { line: 'exec 3>&1 >>"$HOME/out.log"', promptLevel: 1 },
    { line, promptLevel: 1 },
    { line: 'exec >&3 3>&-', promptLevel: 1 },
    { line: 'cat "$HOME/out.log"', promptLevel: 1 }
  ])
  expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
  const shown = run.steps[1].output.split(/\r?\n/)
  expect(shown).toContain('err-x')
  expect(shown, 'stdout came back onto the screen').not.toContain('out-x')
  expect(run.steps[3].output.split(/\r?\n/), 'stdout did not reach the file it was sent to').toContain('out-x')
  const end = run.spooledEvents!.find(row => row.command === line && row.subtype === 'command_end')!
  expect(end).toMatchObject({ completeness: 'metadata-only', output_disposition: 'not-captured' })
  expect(end).not.toHaveProperty('stdout')
}, 60_000)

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


const execPty = process.platform === 'win32' ? it.skip : requires('pty').ok ? it : it.skip
const execBash = systemBash32 ? '/bin/bash' : undefined

execPty('closes the replaced Bash record and keeps its tty (exec bash)', async () => {
  await expectExecShell(target, 'bash', 'exec bash', execBash)
}, 60_000)

execPty('records failed execs with their exit status and leaves Bash running', async () => {
  const failed = ['exec no-such-shell', 'exec "$HOME/bash"']
  const run = await runHookedShell(target, 'bash', [...failed, 'echo survived-exec'].map(line =>
    ({ line, promptLevel: 1 })), 'shopt -s execfail; mkdir "$HOME/bash"', execBash)
  expect(run.ok, run.error).toBe(true)
  const events = run.spooledEvents!
  const next = events.find(row => row.command === 'echo survived-exec' && row.subtype === 'command_end')!
  expect(next?.exit_code).toBe(0)
  expect(run.steps[2].output.split('\n')).toContain('survived-exec')
  for (const [index, line] of failed.entries()) {
    const start = events.find(row => row.command === line && row.subtype === 'command_start')!
    const rows = events.filter(row => row.command_id === start.command_id)
    expect(rows.map(row => row.subtype), line).toEqual(['command_start', 'command_end'])
    expect(rows[1]).toMatchObject({ exit_code: index === 0 ? 127 : 126, terminalId: next.terminalId })
  }
  expect(events.find(row => row.command === failed[1] && row.subtype === 'command_start'))
    .toMatchObject({ class: 'native' })
}, 60_000)
