import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { requires } from './helpers/requires'
import { runZsh, relaysLeftBy, startCollector, hookPath, withoutBashSetpgidLine, type ShellTarget, type ZshReport } from './helpers/zsh-pty'

// The bash twin of zsh-transparency.pty.test.ts: is the shell the same shell
// with the adapter loaded? Same keystrokes twice, bare and adapted, compared.
// (zsh original follows.)
//
// Spec 052 / issue #288: is the shell the same shell with the adapter loaded?
//
// The relay's promise (spec.md FR-006, research.md D1) is that it records a
// command without changing what the operator experiences. Nothing had checked
// that against a real terminal for anything but `nc`, and the issue lists what
// an operator notices first: `ls` colour and columns, `isatty`, window size,
// UTF-8, Ctrl-C, Ctrl-Z, aliases.
//
// The method is the nc test's: the same keystrokes twice, once in a bare zsh
// and once with the adapter, and the observable results compared. A bare run
// is the oracle because "what a terminal should do" is not something a string
// can say, while "what it does without RedLog" is.
//
// What this found, the first time it was run: the relay handed every command a
// PIPE for stdout and stderr, so a relayed `ls` printed one name per line with
// no colour, `[ -t 1 ]` was false, and `os.get_terminal_size()` raised ENOTTY.
// The same keystrokes in a bare shell did none of that. Nothing else in the
// suite could have said so — every assertion was about what was recorded, and
// the record was fine. Those three are now EQUAL assertions: the relay gives
// the command a pseudo-terminal instead (hooks/redlog-relay.py `pty`), and
// what is stored is the cleaned text. One pseudo-terminal for stdout AND stderr
// since #849: two of them kept each stream in order and nothing kept them in
// order against each other, so `echo a; echo b >&2; echo c` showed `a c b`.

const target: ShellTarget = { prefix: [], toShellPath: (p) => p, label: 'local bash' }
const listen = requires('listen')
const describeShell = process.platform === 'win32' ? describe.skip : listen.describe

const ROWS = 30
const COLS = 100

// A real directory colour, set explicitly. Left to the environment, whether
// `ls` colours anything depends on a dircolors file the test machine may not
// have, and the comparison would then be about the machine.
//
// Test commands stay short: past the terminal width zle redraws the line and
// the driver's echo-stripping no longer recognises it. The probes live in files
// the rc writes instead.
const RC = [
  `export LS_COLORS='di=01;34'`,
  `export CLICOLOR=1 LSCOLORS=exfxcxdxbxegedabagacad`,
  `alias ll='ls -l'`,
  process.platform === 'darwin' ? `alias ls='ls -G'` : `alias ls='ls --color=auto'`,
  `cat > $HOME/isatty.sh <<'EOF'`,
  `for n in 0 1 2; do if [ -t $n ]; then printf "fd$n=tty "; else printf "fd$n=pipe "; fi; done; echo`,
  `EOF`,
  `export PAGER=less`,
  `unset GIT_PAGER`,
  `cat > $HOME/pager.sh <<'EOF'`,
  `seq 1 200 | \${PAGER:-less}`,
  `EOF`,
  // A pager that is not interactive, for `git log`: it names itself and passes
  // its stdin on. The repository's `core.pager` is this, so git resolves it the
  // way it does for the operator, with or without the adapter.
  `cat > $HOME/marker-pager.sh <<'EOF'`,
  `echo PAGED-BY-OPERATOR-PAGER; cat`,
  `EOF`,
  `cat > $HOME/gitrepo.sh <<'EOF'`,
  `cd $HOME && git init -q repo && cd repo && git config core.pager "sh $HOME/marker-pager.sh" && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m paged-commit-subject`,
  `EOF`,
  `cat > $HOME/winsz.py <<'EOF'`,
  `import os; print(os.get_terminal_size().columns)`,
  `EOF`,
  ''
].join('\n')
// #849: the order stdout and stderr reach the screen. The line writes a, b and
// c, then `gate849` opens a FIFO the relay is waiting on, so the relay does not
// look at its descriptors until all three are written: the one moment at which
// a relay that reads stdout before stderr gets it wrong, made certain by an
// event in the shell and not by a sleep. Bare, `gate849` does nothing.
// `python3` is wrapped only for the first relay's `pty` call; the wrapper holds
// that process's first select() and then runs the shipped relay unchanged.
const ORDER_LINE = 'echo a; echo b >&2; echo c; gate849'
const orderRc = (adapter: boolean): string => [
  `gate849() { [ -n "$REDLOG_849_GATE" ] && printf 1 > "$REDLOG_849_GATE"; return 0; }`,
  ...(adapter ? [
    `export REDLOG_849_GATE=$HOME/gate849`,
    `mkfifo "$REDLOG_849_GATE"`,
    `cat > $HOME/gate-select.py <<'EOF'`,
    `import os, runpy, select, sys`,
    `gate = os.environ["REDLOG_849_GATE"]`,
    `original = select.select`,
    `held = os.path.expanduser("~/gate849.held")`,
    // The relay's read loop, told by its 50 ms: a warm relay selects before it
    // has a command, and the process that forks it selects too.
    `def first_select(*args):`,
    `    if len(args) == 4 and args[3] == 0.05:`,
    `        select.select = original`,
    `        try:`,
    `            os.close(os.open(held, os.O_CREAT | os.O_EXCL))`,
    `        except FileExistsError:`,
    `            return original(*args)`,
    `        with open(gate, "rb", buffering=0) as fifo:`,
    `            assert fifo.read(1) == b"1"`,
    `    return original(*args)`,
    `select.select = first_select`,
    `sys.argv = sys.argv[1:]`,
    `runpy.run_path(sys.argv[0], run_name="__main__")`,
    `EOF`,
    // Once. The line under test starts the first relay of this shell, and that
    // is the one to hold. Held every time, the relay of the closing `exit` waited
    // on a FIFO nobody would write to again, in a HOME that was then deleted:
    // it never looked at its owner and never ended (#41). The mark is a file
    // because the relay is started from a command substitution, whose variables
    // the shell never sees.
    `python3() { case "$2" in pty|warm) command python3 "$HOME/gate-select.py" "$@" ;; *) command python3 "$@" ;; esac; }`
  ] : []),
  ''
].join('\n')
const DIR_COLOUR = process.platform === 'darwin' ? '\u001b[34m' : '\u001b[01;34m'

/** Straight-line commands: type, wait for the prompt. */
const PLAIN = [
  'sh $HOME/isatty.sh',                                       // 0
  'ls -d /usr /etc /var',                                     // 1  aliased to --color=auto
  'ls /usr',                                                  // 2  columns or one per line
  'stty size',                                                // 3  reads stdin
  'tput cols',                                                // 4
  'python3 $HOME/winsz.py 2>&1 | tail -1',                    // 5  a pipeline: the relay stands down
  'python3 $HOME/winsz.py',                                   // 6  reads fd 1
  `printf 'caf\\xc3\\xa9 \\xe4\\xbd\\xa0\\xe5\\xa5\\xbd\\n'`,   // 7  UTF-8
  `sh -c 'exit 7'`,                                           // 8
  'echo rc=$?',                                               // 9
  'll -d /usr',                                               // 10 alias
  'printf "a\\nb\\n" | wc -l',                                // 11 pipeline
  'echo to-a-file > $HOME/redirected.txt; cat $HOME/redirected.txt', // 12
  'sh -c "echo out; echo err >&2" 2>&1',                      // 13
  'sh -c "echo out; echo err >&2"',                           // 14 recorded apart
  `printf 'one\\rtwo\\rthree\\n'`,                            // 15 a redrawn line
  `printf 'x\\ny\\n'`                                         // 16 plain newlines
]

// A command that starts a pager of its own (`git log`, `man`). Bare, the pager
// draws a page and waits for a key. Under the relay it runs the operator's own
// pager on the real terminal (see the LIMIT block), so the same keystrokes are
// the same lists in both runs: the line, a wait for `less` to draw, `q`.
// A redirection makes the relay stand down, so READ_PAGERS is NOT diverted and
// reads the pager settings as the operator has them. `echo $PAGER` on its own
// is diverted, and so sees what the relay set — see the LIMIT block.
const READ_PAGERS = 'echo pager=$PAGER git=${GIT_PAGER-unset} > $HOME/p.txt; cat $HOME/p.txt'
const PAGER_BARE = [
  { line: 'sh $HOME/pager.sh', until: 'pager.sh' },
  { sh: 'sleep 2' },
  { raw: 'q' },
  READ_PAGERS,
  'echo pager=$PAGER'
] as const
// `git log` in a throwaway repository, from the adapted shell only: a real git
// whose pager is the marker above. Not run where there is no git.
const hasGit = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0
const GIT_STEPS = hasGit ? ['sh $HOME/gitrepo.sh', 'cd $HOME/repo', 'git log', 'git log | cat'] : []
const PAGER_ADAPTED = [...PAGER_BARE, ...GIT_STEPS] as const

const SIGNALS = [
  // Ctrl-C on a command the relay holds. The line's own echo contains the
  // text waited for, so this returns as soon as it is typed; waitFor then
  // holds the interrupt until `sleep` is actually running.
  { line: 'sleep 31', until: 'sleep 31' },
  { foreground: 'sleep' },
  { raw: '\u0003' },
  'echo rc=$?',
  // Ctrl-Z and fg: a command suspended and resumed still finishes, and its
  // output still reaches the terminal after the resume.
  { line: `sh -c 'sleep 4; echo after-resume'`, until: 'after-resume' },
  { foreground: 'sh' },
  { raw: '\u001a' },
  'jobs',
  { line: 'fg', until: 'after-resume' },
  { prompt: true as const },
  'echo rc=$?'
] as const

describeShell(`terminal transparency, with and without the adapter (${target.label})`, () => {
  let collector: Awaited<ReturnType<typeof startCollector>>
  const token = 'transparency-token'
  const out: Record<string, ZshReport> = {}

  const adapterRc = (): string => `${RC}source ${hookPath(target, 'shell-bash-hook.sh')}`
  const run = (rc: string, commands: ReadonlyArray<string | object>, adapter: boolean): Promise<ZshReport> =>
    runZsh(target, {
      shellKind: 'bash',
      rc,
      commands: [...commands] as never,
      redlog: adapter ? { port: collector.port, token } : undefined,
      winsize: [ROWS, COLS],
      keepRaw: true,
      timeoutSeconds: 30,
      totalTimeoutSeconds: 180
    })

  beforeAll(async () => {
    collector = await startCollector(token)
    out.plainBare = await run(RC, PLAIN, false)
    out.plainAdapted = await run(adapterRc(), PLAIN, true)
    out.pagerBare = await run(RC, PAGER_BARE, false)
    out.pagerAdapted = await run(adapterRc(), PAGER_ADAPTED, true)
    out.orderBare = await run(orderRc(false) + RC, [ORDER_LINE], false)
    out.orderAdapted = await run(orderRc(true) + adapterRc(), [ORDER_LINE], true)
    out.signalBare = await run(RC, SIGNALS, false)
    out.signalAdapted = await run(adapterRc(), SIGNALS, true)
  }, 900_000)
  afterAll(async () => { await collector?.close() })

  // `runZsh` already took bash 3.2's own setpgid line out of every step's output.
  const text = (r: ZshReport, i: number): string => (r.steps[i]?.output ?? '').trim()
  const raw = (r: ZshReport, i: number): string => r.steps[i]?.raw ?? ''

  // #41: a relay ends when its shell does. Each of the eight shells above has
  // exited, so any relay still alive was started here and never ended.
  it('leaves no relay running once its shells have exited', async () => {
    const reports = Object.values(out)
    expect(reports.filter((r) => typeof r.shell_pid === 'number'), 'the driver reported no shell pid, so nothing below is being asked').toHaveLength(8)
    expect(await relaysLeftBy(target, reports)).toEqual([])
  }, 30_000)

  it('the baselines ran — otherwise every comparison below is vacuous', () => {
    for (const r of [out.plainBare, out.signalBare]) expect(r.ok, r.error).toBe(true)
    expect(text(out.plainBare, 0)).toBe('fd0=tty fd1=tty fd2=tty')
    expect(raw(out.plainBare, 1), 'the bare shell did not colour ls, so colour proves nothing here').toContain(DIR_COLOUR)
  })

  describe('EQUAL — the adapter must not change these', () => {
    let a: ZshReport
    let b: ZshReport
    beforeAll(() => { a = out.plainAdapted; b = out.plainBare })

    it('the adapted shell ran every command', () => {
      expect(a.ok, a.error).toBe(true)
    })

    it('stdout and stderr are terminals, as they are in a bare shell', () => {
      // A pipe here was the defect: `[ -t 1 ]` false, so every tool that
      // decides its formatting from it decided differently (#288).
      expect(text(a, 0)).toBe(text(b, 0))
    })

    it('`ls` colours and lays out columns as it does without RedLog', () => {
      expect(raw(b, 1)).toContain(DIR_COLOUR)
      expect(raw(a, 1)).toContain(DIR_COLOUR)
      // Several names to a line, in the same columns.
      expect(text(b, 2).split('\n').length).toBeLessThan(5)
      expect(text(a, 2)).toBe(text(b, 2))
    })

    it('a program that asks fd 1 for the window size gets the real one', () => {
      expect(text(b, 6)).toBe(String(COLS))
      const diagnostic = JSON.stringify({ steps: a.steps.slice(5, 8), events: collector.events.filter(e => String(e.data.command).includes('winsz.py')) })
      expect(text(a, 6), diagnostic).toBe(text(b, 6))
      // And the same program in a pipeline, which the relay stands down for.
      expect(text(a, 5), diagnostic).toBe(text(b, 5))
    })

    it('the terminal size the command can read from stdin, and from tput', () => {
      expect(text(b, 3)).toBe(`${ROWS} ${COLS}`)
      expect(text(a, 3)).toBe(text(b, 3))
      expect(text(a, 4)).toBe(text(b, 4))
    })

    it('UTF-8 passes through byte for byte', () => {
      expect(text(b, 7)).toBe('café 你好')
      expect(text(a, 7)).toBe(text(b, 7))
    })

    it('the exit status the shell sees', () => {
      expect(text(a, 9)).toBe('rc=7')
      expect(text(a, 9)).toBe(text(b, 9))
    })

    it('aliases still apply', () => {
      expect(text(a, 10)).toBe(text(b, 10))
      expect(text(a, 10)).toMatch(/^d/)
    })

    it('a pipeline and a redirection behave as without it', () => {
      expect(text(a, 11)).toBe(text(b, 11))
      expect(text(a, 12)).toBe(text(b, 12))
      expect(text(a, 13)).toBe(text(b, 13))
    })

    it('stdout and stderr reach the screen in the order they were written (#849)', () => {
      const letters = (r: ZshReport): string[] => text(r, 0).split('\n').map((l) => l.trim()).filter((l) => /^[abc]$/.test(l))
      for (const r of [out.orderBare, out.orderAdapted]) expect(r.ok, r.error).toBe(true)
      expect(letters(out.orderBare), 'the bare shell is the oracle').toEqual(['a', 'b', 'c'])
      expect(letters(out.orderAdapted), JSON.stringify(out.orderAdapted.steps)).toEqual(['a', 'b', 'c'])
      // The record holds the same order, not a first stream and then a second.
      const start = collector.events.find((e) => e.data.subtype === 'command_start' && e.data.command === ORDER_LINE)
      const end = collector.events.find((e) => e.data.subtype === 'command_end' && e.data.command_id === start?.data.command_id)
      expect(end?.data, 'no command_end for the ordering line').toMatchObject({ stdout: 'a\nb\nc\n', stdout_stderr: 'merged' })
    })
  })

  describe('RECORD — what is stored is readable, and says that stdout and stderr are one stream', () => {
    const endOf = (needle: string): Record<string, unknown> => {
      const start = collector.events.find((e) => e.data.subtype === 'command_start'
        && String(e.data.command ?? '') === needle)
      expect(start, `no command_start for ${needle}`).toBeTruthy()
      const end = collector.events.find((e) => e.data.subtype === 'command_end'
        && e.data.command_id === start!.data.command_id)
      expect(end, `no command_end for ${needle}`).toBeTruthy()
      return end!.data
    }

    it('keeps colour on the screen and out of the stored text', () => {
      const end = endOf(PLAIN[1])
      // The bytes the terminal was sent had colour in them (asserted above);
      // the stored copy does not, because a reader of the record wants names.
      expect(String(end.stdout)).toBe(`${text(out.plainBare, 1)}\n`)
      expect(end).toMatchObject({ completeness: 'complete', output_disposition: 'captured' })
    })

    it('stores stdout and stderr as one stream, marked, with no stderr keys', () => {
      // #849. One terminal for both, so the record cannot tell them apart and
      // says so: the text is in `stdout`, `stdout_stderr` says it is merged,
      // and there is no `stderr` key at all (an empty one would claim that
      // stderr printed nothing).
      const end = endOf(PLAIN[14])
      // Bash 3.2 can print its own "child setpgid … Operation not permitted"
      // into the command's terminal when the child has exec'd first; the
      // relay records it like any other byte there. It is not the command's.
      const stored = String(end.stdout)
      const stdout = withoutBashSetpgidLine(stored)
      expect(stdout).toBe('out\nerr\n')
      expect(end.stdout_stderr).toBe('merged')
      expect(end.stdout_bytes).toBe(8 + Buffer.byteLength(stored) - Buffer.byteLength(stdout))
      expect(Object.keys(end).filter((k) => k.startsWith('stderr'))).toEqual([])
    })

    it('stores the line a progress bar ended on, not every redraw of it', () => {
      expect(String(endOf(PLAIN[15]).stdout)).toBe('three\n')
    })

    it('counts the bytes the command wrote, not the ones the pty added', () => {
      // The slave turns \n into \r\n unless told not to, and the cleaned text
      // cannot show it — cleaning folds \r\n back. The byte count can: it is
      // of everything that passed (Stream's contract), so six here would be
      // the pty's carriage returns being counted as the command's output.
      const end = endOf(PLAIN[16])
      expect(String(end.stdout)).toBe('x\ny\n')
      expect(end.stdout_bytes).toBe(4)
    })
  })

  describe('LIMIT — differences that are chosen, and written down', () => {
    it('a pager started by a relayed command runs on the operator\'s terminal, and its content is not recorded (a script pager and `git log`)', () => {
      // With a terminal on stderr, `less` takes its keyboard from it, and that
      // terminal is the relay's, which nobody types into: the pager draws a
      // page and never reads a key. Measured — the first version of the pty
      // relay hung on `git log` exactly this way. The pager variables point at
      // a script the relay wrote, which runs the operator's own pager on
      // /dev/tty instead; the page is the same as bare, and none of it reaches
      // the relay, so the record says the output was interactive.
      const bare = out.pagerBare
      const adapted = out.pagerAdapted
      expect(bare.ok, bare.error).toBe(true)
      expect(text(bare, 2), 'the bare shell did not page, so there is nothing to compare').toMatch(/\n?1\n2\n3/)
      expect(adapted.ok, adapted.error, 'the pager held the prompt').toBe(true)
      expect(text(adapted, 2), 'the operator did not see the pager\'s page').toMatch(/\n?1\n2\n3/)
      const end = collector.events.find((e) => e.data.subtype === 'command_end'
        && e.data.command === 'sh $HOME/pager.sh')?.data
      expect(end, 'no command_end for the pager line').toBeTruthy()
      expect(String(end?.stdout), 'the page was recorded').not.toContain('200')
      expect(end).toMatchObject({ stdout: '', output_disposition: 'interactive', completeness: 'metadata-only' })
      if (!hasGit) return
      // The same with a real `git log`, whose pager the repository names. One
      // case, not two: a new `it` in this skipped-on-win32 block would move the
      // skip baseline.
      const endOf = (line: string): Record<string, unknown> | undefined => collector.events.find(
        (e) => e.data.subtype === 'command_end' && e.data.command === line)?.data
      // The operator's pager ran and showed the commit.
      expect(text(adapted, 7)).toContain('PAGED-BY-OPERATOR-PAGER')
      expect(text(adapted, 7)).toContain('paged-commit-subject')
      expect(endOf('git log')).toMatchObject({ stdout: '', output_disposition: 'interactive' })
      // A pipe: git does not page, so everything went through the relay.
      expect(text(adapted, 8)).toContain('paged-commit-subject')
      expect(text(adapted, 8)).not.toContain('PAGED-BY-OPERATOR-PAGER')
      expect(String(endOf('git log | cat')?.stdout)).toContain('paged-commit-subject')
      expect(endOf('git log | cat')).toMatchObject({ output_disposition: 'captured' })
    })

    it('puts the pager settings back at the prompt, as the operator had them', () => {
      expect(text(out.pagerAdapted, 3)).toBe('pager=less git=unset')
      expect(text(out.pagerAdapted, 3)).toBe(text(out.pagerBare, 3))
    })

    it('but a command line that EXPANDS the pager variables sees the relay\'s script, not the operator\'s value', () => {
      // preexec runs before the line is expanded, so `echo $PAGER` reads what
      // the relay has just set: a path to its script, one word, not `cat` and
      // not `less`. A limit of doing it in the shell's own environment — a
      // command's environment cannot be changed from preexec.
      expect(text(out.pagerBare, 4)).toBe('pager=less')
      expect(text(out.pagerAdapted, 4)).toMatch(/^pager=\S+\/pager-PAGER$/)
    })
  })

  describe('signals', () => {
    it('Ctrl-C ends a relayed command and returns the prompt with the same status', () => {
      const a = out.signalAdapted
      const b = out.signalBare
      expect(a.ok, a.error).toBe(true)
      expect(text(b, 3)).toBe('rc=130')
      expect(text(a, 3)).toBe('rc=130')
    })

    it('Ctrl-Z suspends a relayed command, `jobs` lists it, `fg` finishes it', () => {
      const a = out.signalAdapted
      const b = out.signalBare
      expect(text(b, 7)).toMatch(/suspended|stopped/i)
      expect(text(a, 7)).toMatch(/suspended|stopped/i)
      // `fg` returns when its own echo appears, so the output that arrives
      // AFTER the resume lands in the prompt wait that follows.
      expect(text(a, 8) + text(a, 9)).toContain('after-resume')
      expect(text(b, 8) + text(b, 9)).toContain('after-resume')
      expect(text(a, 10)).toBe(text(b, 10))
    })
  })
})
