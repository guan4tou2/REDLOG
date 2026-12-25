import { describe, it, expect } from 'vitest'
import { requires } from './helpers/requires'
import { findShellTarget, runZsh, startCollector, hookPath, type ShellTarget, type CapturedEvent } from './helpers/zsh-pty'

// Split from zsh-auto-capture.pty.test.ts so that a worker runs it beside
// the other parts instead of after them: the terminal boundary, prompt rendering, pagers and the operator's jobs.
// The adapter and the harness are the same; see that file's header.

const target: ShellTarget | null = findShellTarget()
const listen = requires('listen')
const describeShell = target ? listen.describe : describe.skip

const shellEvents = (events: CapturedEvent[], subtype: string, match: string): CapturedEvent[] =>
  events.filter((e) => e.agentType === 'shell'
    && e.data.subtype === subtype
    && String(e.data.command ?? '').includes(match))

describeShell('terminal application boundary in real POSIX adapters', () => {
  it.each(['zsh', 'bash'] as const)('stops an existing %s adapter after narrowing, regardless of inherited app hints', async shellKind => {
    const collector = await startCollector('app-scope')
    const rc = `mkdir -p "$HOME/.redlog"\nprintf 'all\\n' > "$HOME/.redlog/terminal-app"\nsource ${hookPath(target!, shellKind === 'zsh' ? 'shell-zsh-hook.zsh' : 'shell-bash-hook.sh')}`
    try {
      for (const terminal of ['WarpTerminal', 'Apple_Terminal', '']) {
        const before = collector.events.length
        const report = await runZsh(target!, {
          shellKind, rc,
          redlog: { port: collector.port, token: 'app-scope' },
          env: { TERM_PROGRAM: terminal, WT_SESSION: '', REDLOG_TERMINAL: '', REDLOG_EXTERNAL_SESSION: '' },
          commands: ['echo app-probe', `printf 'WindowsTerminal\\n' > "$HOME/.redlog/terminal-app"`, 'echo after-exclusion'],
          timeoutSeconds: 30
        })
        expect(report.ok, report.error).toBe(true)
        expect(report.steps[0].output).toContain('app-probe')
        expect(report.steps[2].output).toContain('after-exclusion')
        const events = collector.events.slice(before)
        expect(events.some(e => String(e.data.command).includes('app-probe'))).toBe(true)
        expect(events.some(e => String(e.data.command).includes('after-exclusion'))).toBe(false)
      }
    } finally { await collector.close() }
  }, 180_000)
})


describeShell('existing prompt rendering', () => {
  it('drains command output before another precmd hook renders a prompt', async () => {
    const collector = await startCollector('prompt-order')
    try {
      const report = await runZsh(target!, {
        rc: `autoload -Uz add-zsh-hook\n_existing_prompt() { print -rn -- 'EXISTING-PROMPT'; }\nadd-zsh-hook precmd _existing_prompt\nsource ${hookPath(target!, 'shell-zsh-hook.zsh')}`,
        commands: ['echo command-visible'],
        redlog: { port: collector.port, token: 'prompt-order' },
        timeoutSeconds: 30
      })
      expect(report.ok, report.error).toBe(true)
      const end = shellEvents(collector.events, 'command_end', 'command-visible')[0]
      expect(end?.data.stdout).toBe('command-visible\n')
      expect(report.steps[0].output.indexOf('command-visible')).toBeLessThan(report.steps[0].output.indexOf('EXISTING-PROMPT'))
    } finally { await collector.close() }
  }, 300_000) // includes the queue for the WSL lock when run from Windows
})

// #850. A pager is kept out of the relay by the classifier, and the classifier
// read a line by its first word, or stage by stage inside one pipeline. `|&`
// was not a pipe to it, and `;` `&&` `||` were not looked at, so the pager in
// either of these lines was relayed: its stderr was a pty nobody types into,
// `q` went nowhere and the prompt never came back. The class is checked too,
// but what this holds is the terminal: the pager draws, leaves on `q`, and the
// next command runs.
describeShell('a pager the classifier used to miss can be left', () => {
  it.each([
    ['through |&', 'seq 1 300 |& less'],
    ['in a later command of the line', 'cd /tmp; less $HOME/f300.txt']
  ])('%s', async (_name, line) => {
    const collector = await startCollector('pager-850')
    try {
      const run = await runZsh(target!, {
        rc: `seq 1 300 > $HOME/f300.txt\nexport LESS=\nsource ${hookPath(target!, 'shell-zsh-hook.zsh')}`,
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
describeShell(`the operator's $! and jobs are their own (${target?.label ?? 'no zsh reachable'})`, () => {
  it('$! on the next line is the job the operator started, and kill and wait act on it', async () => {
    const collector = await startCollector('bang-851')
    try {
      const run = await runZsh(target!, {
        rc: `source ${hookPath(target!, 'shell-zsh-hook.zsh')}`,
        commands: [
          'sleep 30 &',
          // Its own line: the relay for THIS line is started before it runs.
          'echo "bang=$! child=$(pgrep -P $$ -x sleep)"',
          // Running jobs only: bash 3.2 also lists a finished entry carrying
          // this line's own text (#852), which is not what is being held here.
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
      const run = await runZsh(target!, {
        rc: `source ${hookPath(target!, 'shell-zsh-hook.zsh')}`,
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
      expect(after?.data).toMatchObject({ stdout: 'after-interrupt\n', exit_code: 0 })
    } finally {
      await collector.close()
    }
  }, 120_000)
})
