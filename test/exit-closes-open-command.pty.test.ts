import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import {
  findShellTarget, runInShell, runZsh, startCollector, hookPath,
  type ShellTarget, type CapturedEvent, type ZshReport
} from './helpers/zsh-pty'

// #102. The operator types `exit` in an external shell. The hook sent
// `command_start` for the line, the shell ended, no prompt followed, so no
// `command_end` was ever sent and the Activity row read "unfinished" for good.
// The exiting shell now closes its own line from the exit path (bash's EXIT
// trap, zsh's `zshexit`), through the same function the prompt uses.
//
// What must NOT be sent matters as much as what must: a closed terminal reaches
// the same exit path, with a status that is not the running command's, and a
// subshell's `exit` reaches it with the parent's line still open.

const zshTarget: ShellTarget | null = findShellTarget()
// Where the shell is on the other side of `wsl.exe` the bash under test is that
// WSL's own. Git Bash has no python `pty`, which is what drives these.
const bashTarget: ShellTarget | null = process.platform === 'win32'
  ? zshTarget
  : { prefix: [], toShellPath: (p) => p, label: 'local bash' }

const kinds = [
  { name: 'zsh', target: zshTarget, hook: 'shell-zsh-hook.zsh' },
  { name: 'bash', target: bashTarget, hook: 'shell-bash-hook.sh' }
] as const

const listen = requires('listen')

const ofShell = (events: CapturedEvent[], subtype: string): CapturedEvent[] =>
  events.filter((e) => e.agentType === 'shell' && e.data.subtype === subtype)
/** What arrived, one line each, for a failure message. */
const dump = (events: CapturedEvent[]): string =>
  events.map((e) => `${String(e.data.subtype)} ${JSON.stringify(e.data.command)} exit=${String(e.data.exit_code)} id=${String(e.data.command_id)}`).join('\n')
const named = (events: CapturedEvent[], subtype: string, command: string): CapturedEvent[] =>
  ofShell(events, subtype).filter((e) => e.data.command === command)

for (const kind of kinds) {
  const describeShell = kind.target ? listen.describe : describe.skip

  describeShell(`a line that ends the shell is ended in ${kind.name} (${kind.target?.label ?? 'no shell reachable'})`, () => {
    const target = kind.target!
    const token = `exit-closes-${kind.name}`
    // On the shell's own side and named here, so the operator's EXIT trap can
    // leave something that is read after the shell is gone.
    const probe = `/tmp/redlog-exit-closes-${kind.name}-${process.pid}-${Date.now()}`

    const drive = async (
      commands: Parameters<typeof runZsh>[1]['commands'],
      extra: { rc?: string[]; redlog?: Parameters<typeof runZsh>[1]['redlog']; nested?: boolean; env?: Record<string, string> } = {}
    ): Promise<{ run: ZshReport; events: CapturedEvent[] }> => {
      const collector = await startCollector(token)
      try {
        const run = await runZsh(target, {
          shellKind: kind.name,
          nestedShells: extra.nested,
          rc: [...(extra.rc ?? []), `source ${hookPath(target, kind.hook)}`].join('\n'),
          commands,
          env: extra.env,
          redlog: extra.redlog ?? { port: collector.port, token },
          timeoutSeconds: 40
        })
        return { run, events: [...collector.events] }
      } finally {
        await collector.close()
      }
    }

    afterAll(async () => { await runInShell(target, `rm -rf '${probe}'*`) })

    describe('bare exit after an ordinary prompt', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        result = await drive(['echo first', 'false', { exit: 'exit' }])
      }, 300_000)

      it('ends the exit line once, with the status the shell leaves with', () => {
        const { run, events } = result
        expect(run.ok, run.error).toBe(true)
        expect(run.steps.at(-1)?.output).toBe('1')
        const starts = named(events, 'command_start', 'exit')
        const ends = named(events, 'command_end', 'exit')
        expect(starts).toHaveLength(1)
        expect(ends).toHaveLength(1)
        expect(ends[0].data.exit_code).toBe(1)
        expect(ends[0].data.command_id).toBe(starts[0].data.command_id)
      })

      it('sends no second end for lines the prompt already ended', () => {
        const { events } = result
        expect(named(events, 'command_end', 'echo first')).toHaveLength(1)
        expect(named(events, 'command_end', 'false')).toHaveLength(1)
        expect(named(events, 'command_end', 'false')[0].data.exit_code).toBe(1)
        // Every start has exactly one end.
        const startIds = ofShell(events, 'command_start').map((e) => e.data.command_id)
        const endIds = ofShell(events, 'command_end').map((e) => e.data.command_id)
        expect(endIds.sort()).toEqual(startIds.sort())
      })
    })

    describe('exit with a status, and an operator EXIT trap in bash', () => {
      let result: Awaited<ReturnType<typeof drive>>
      let seenByTrap = ''
      beforeAll(async () => {
        result = await drive([{ exit: 'exit 3' }], {
          rc: kind.name === 'bash'
            // The operator's own trap: it must still run, with the shell's
            // status in `$?`, and must not change what the shell exits with.
            ? [`trap 'echo "status=$?" > "${probe}-trap"; false' EXIT`]
            : []
        })
        if (kind.name === 'bash') seenByTrap = (await runInShell(target, `cat '${probe}-trap'`)).stdout.trim()
      }, 300_000)

      it('ends the line with that status, and the shell leaves with it', () => {
        const { run, events } = result
        expect(run.ok, run.error).toBe(true)
        expect(run.steps[0].output).toBe('3')
        const ends = named(events, 'command_end', 'exit 3')
        expect(ends).toHaveLength(1)
        expect(ends[0].data.exit_code).toBe(3)
        expect(ends[0].data.command_id).toBe(named(events, 'command_start', 'exit 3')[0].data.command_id)
        expect(typeof ends[0].data.duration_sec).toBe('number')
      })

      if (kind.name === 'bash') {
        it('still runs the operator’s own EXIT trap, which still sees the status', () => {
          expect(seenByTrap).toBe('status=3')
        })
      }
    })

    describe('exit with recording stopped', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        result = await drive(['redlog stop', { exit: 'exit 3' }])
      }, 300_000)

      it('sends nothing for it, and the shell still leaves with its status', () => {
        const { run, events } = result
        expect(run.ok, run.error).toBe(true)
        expect(run.steps.at(-1)?.output).toBe('3')
        expect(events.filter((e) => String(e.data.command ?? '').startsWith('exit'))).toHaveLength(0)
      })
    })

    describe('end of input at an idle prompt', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        // Ctrl-D: the shell ends with no line typed, so nothing is open.
        result = await drive(['echo before', { exit: '\u0004' }])
      }, 300_000)

      it('sends nothing, no end and no start', () => {
        const { run, events } = result
        expect(run.ok, run.error).toBe(true)
        const commands = ofShell(events, 'command_start').concat(ofShell(events, 'command_end')).map((e) => e.data.command)
        expect(commands.sort(), dump(events)).toEqual(['echo before', 'echo before'])
      })
    })

    describe('a subshell that exits while the line is open', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        // `true &&` makes the line one the hook traces; the subshell's exit
        // reaches the exit path with the parent's line still open.
        result = await drive([
          'true && ( exit 5 )',
          'true && x=$(exit 6)',
          { exit: 'exit' }
        ])
      }, 300_000)

      it('does not end the parent’s line from inside the subshell', () => {
        const { run, events } = result
        expect(run.ok, run.error).toBe(true)
        // The prompt ends each of them once, with the parent's `$?`.
        const first = named(events, 'command_end', 'true && ( exit 5 )')
        const second = named(events, 'command_end', 'true && x=$(exit 6)')
        expect(first).toHaveLength(1)
        expect(first[0].data.exit_code).toBe(5)
        expect(second).toHaveLength(1)
        expect(second[0].data.exit_code).toBe(6)
      })

      it('still ends the real exit afterwards', () => {
        const { events } = result
        const ends = named(events, 'command_end', 'exit')
        expect(ends).toHaveLength(1)
        expect(ends[0].data.exit_code).toBe(6)
      })
    })

    describe('a closed terminal while a command runs', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        // The terminal goes away under `sleep`: the shell is hung up with the
        // line open, and the line names `exit`, so only the terminal being
        // gone says its status (1 in zsh, 0 in bash) is not the line's own.
        result = await drive([{ hangup: 'sleep 30; exit' }])
      }, 300_000)

      it('invents no exit code: the line stays unfinished', () => {
        const { run, events } = result
        expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
        expect(named(events, 'command_start', 'sleep 30; exit'), dump(events)).toHaveLength(1)
        expect(named(events, 'command_end', 'sleep 30; exit'), dump(events)).toHaveLength(0)
      })
    })

    describe('a hang-up signal while the terminal is still there', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        // Status 1 in zsh and 0 in bash are what a hang-up leaves in `$?`; a
        // line that does not name `exit` says that status is not its own.
        result = await drive([{ exit: 'kill -HUP $$' }])
      }, 300_000)

      it('invents no exit code: the line stays unfinished', () => {
        const { run, events } = result
        expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
        expect(named(events, 'command_start', 'kill -HUP $$'), dump(events)).toHaveLength(1)
        expect(named(events, 'command_end', 'kill -HUP $$'), dump(events)).toHaveLength(0)
      })
    })

    describe('a hang-up signal on a line that names `exit`', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        // The terminal is still there and the line names `exit`, which never
        // ran. This is also what a closed terminal looks like on macOS, where
        // the terminal still answers as one while the shell goes.
        result = await drive([{ exit: 'kill -HUP $$; exit' }])
      }, 300_000)

      it('invents no exit code: the line stays unfinished', () => {
        const { run, events } = result
        expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
        expect(named(events, 'command_start', 'kill -HUP $$; exit'), dump(events)).toHaveLength(1)
        expect(named(events, 'command_end', 'kill -HUP $$; exit'), dump(events)).toHaveLength(0)
      })
    })

    describe('a bare `exit` after a command that failed', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        // 1 is also what a hang-up leaves in zsh. Here it is `false`'s own.
        result = await drive([{ exit: 'false; exit' }])
      }, 300_000)

      it('ends the line with the status it passed on', () => {
        const { run, events } = result
        expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
        expect(run.steps[0].output).toBe('1')
        const ends = named(events, 'command_end', 'false; exit')
        expect(ends, dump(events)).toHaveLength(1)
        expect(ends[0].data.exit_code).toBe(1)
      })
    })

    describe('RedLog unreachable', () => {
      let result: Awaited<ReturnType<typeof drive>>
      beforeAll(async () => {
        // A project is open and nothing answers: the end goes to the spool, as
        // any other would.
        result = await drive([{ exit: 'exit 3' }], {
          nested: true,
          redlog: { port: 1, token },
          // The native spool in this HOME, not the Windows profile's (#326).
          env: { WSL_DISTRO_NAME: '' }
        })
      }, 300_000)

      it('spools the end like any other', () => {
        const { run } = result
        expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
        const spooled = run.spooledEvents ?? []
        const starts = spooled.filter((e) => e.subtype === 'command_start' && e.command === 'exit 3')
        const ends = spooled.filter((e) => e.subtype === 'command_end' && e.command === 'exit 3')
        expect(starts, JSON.stringify(spooled)).toHaveLength(1)
        expect(ends, JSON.stringify(spooled)).toHaveLength(1)
        expect(ends[0].exit_code).toBe(3)
        expect(ends[0].command_id).toBe(starts[0].command_id)
      })
    })
  })
}
