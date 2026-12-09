import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import {
  findShellTarget, runZsh, startCollector, hookPath, closedPort, spooledEnds, SPOOLED_ENDS_RC, SPOOLED_ENDS_COMMAND,
  type ShellTarget, type CapturedEvent, type SpooledEnd
} from './helpers/zsh-pty'

// A command that prints a lot still has a record.
//
// `_redlog_send_event` used to hand the whole event to `python3 -c` as ONE
// argument. Linux caps a single argument at 128 KiB (MAX_ARG_STRLEN) and the
// relay keeps up to 8 MiB per stream, so for any command whose output passed
// about 110 KB the exec failed — and `|| return 0` hid it. No `command_end`, no
// exit code, no spool file: a `seq 40000` left a `command_start` and nothing
// else. The commands that hit it are the ones worth recording — a long nmap, a
// ffuf run, a dump — and research.md D2 had promised the relay avoids exactly
// this ("argv-size … hazard").
//
// Nothing caught it because every test printed a line or two.
//
// Where a large body is, by state (hooks/redlog-relay.py, `maybe_start`):
//
//   - the project's identity is there and RedLog is not answering: the whole
//     body is INSIDE `command_end`, which waits in the spool for replay. This
//     is the event the argv limit destroyed, so this is where it is checked;
//   - a project is open and RedLog answers: past 16 KiB the body is sent as
//     `command_output` records, and `command_end` carries the counts and says
//     `partial`. Under a burst the relay's queue drops part of it and counts
//     what it dropped; what is held here is that every byte is accounted for,
//     not that none was dropped.
//
// Before #856 the first set ran against a live collector with NO identity
// file, a state in which the relay could not send output records. The
// adapters no longer relay in that state at all (no project, nobody to keep
// the output), so the inline record is read where it still exists.

const target: ShellTarget | null = findShellTarget()
const listen = requires('listen')
const describeShell = target ? listen.describe : describe.skip

// Probes live in files the rc writes, so no test command is long.
const RC = [
  `cat > $HOME/b-230k.sh <<'EOF'`, `seq 1 40000`, `EOF`,
  `cat > $HOME/b-both.sh <<'EOF'`,
  `i=0; while [ $i -lt 15000 ]; do echo out$i; echo err$i >&2; i=$((i+1)); done`,
  `EOF`,
  `cat > $HOME/b-4m.sh <<'EOF'`, `seq 1 600000`, `EOF`,
  ''
].join('\n')

const endOf = (events: CapturedEvent[], command: string): Record<string, unknown> | undefined =>
  events.find((e) => e.data.subtype === 'command_end' && e.data.command === command)?.data

/** The `command_output` records of one command. */
const outputsOf = (events: CapturedEvent[], commandId: unknown): Record<string, unknown>[] =>
  events.filter((e) => e.data.subtype === 'command_output' && e.data.command_id === commandId).map((e) => e.data)

const COMMANDS = ['sh $HOME/b-230k.sh', 'sh $HOME/b-both.sh', 'sh $HOME/b-4m.sh', 'echo still-recorded']

describeShell(`a command with a large body (${target?.label ?? 'no zsh reachable'})`, () => {
  describe('while RedLog cannot be reached', () => {
    let run: Awaited<ReturnType<typeof runZsh>>
    let ends: SpooledEnd[] = []
    const spooled = (command: string): SpooledEnd | undefined => ends.find((e) => e.command === command)

    beforeAll(async () => {
      run = await runZsh(target!, {
        rc: `${RC}${SPOOLED_ENDS_RC}source ${hookPath(target!, 'shell-zsh-hook.zsh')}`,
        commands: [
          ...COMMANDS,
          // One name and size per line; the bodies themselves are not printed.
          'for f in $HOME/.redlog/pending/*.json; do print -r -- "spooled $(wc -c < $f) $(grep -c command_end $f)"; done',
          SPOOLED_ENDS_COMMAND
        ],
        redlog: {
          port: await closedPort(), token: 'nobody-home',
          identity: { engagementId: 'eng-large', operatorId: 'op-large' }
        },
        // The native spool, in this HOME: under WSL a dead port sends the hook
        // to the Windows profile instead (#326). Unset on CI already.
        env: { WSL_DISTRO_NAME: '' },
        timeoutSeconds: 90,
        totalTimeoutSeconds: 300
      })
      ends = spooledEnds(run.steps[COMMANDS.length + 1]?.output ?? '')
    }, 600_000)

    it('ran', () => {
      expect(run.ok, run.error).toBe(true)
    })

    // The other half of the contract: when the POST cannot happen, the event
    // is spooled for replay. It used to be dropped first, so there was nothing
    // to spool.
    it('keeps the whole event for replay', () => {
      const sizes = run.steps[COMMANDS.length].output.split('\n')
        .map((l) => /^spooled\s+(\d+)\s+(\d+)/.exec(l.trim()))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => ({ bytes: Number(m[1]), isEnd: Number(m[2]) > 0 }))
      const end = sizes.find((s) => s.isEnd && s.bytes > 200_000)
      expect(end, `no spooled command_end of that size: ${JSON.stringify(sizes)}`).toBeTruthy()
    })

    it('records a 229 KB output, with its exit code', () => {
      const end = spooled('sh $HOME/b-230k.sh')
      expect(end, 'command_end was never spooled').toBeTruthy()
      expect(end!.exit_code).toBe(0)
      expect(end!.stdout_bytes).toBe(228894)
      expect(end!.stdout_chars, 'the body was cut').toBeGreaterThan(200_000)
    })

    it('records a command that fills both streams', () => {
      const end = spooled('sh $HOME/b-both.sh')
      expect(end, 'command_end was never spooled').toBeTruthy()
      // One stream since #849: out and err alternate in it, in the order the
      // script wrote them, and the record says it is merged. Its last 16
      // characters are the end of out14999 and all of err14999.
      expect(end!.stdout_bytes).toBe(247_780)
      expect(end!.stdout_tail).toMatch(/14999\nerr14999\n$/)
      expect(end!.stdout_stderr).toBe('merged')
      expect(end!.stderr_keys).toEqual([])
    })

    it('records a multi-megabyte output', () => {
      const end = spooled('sh $HOME/b-4m.sh')
      expect(end, 'command_end was never spooled').toBeTruthy()
      expect(end!.stdout_bytes).toBe(4_088_895)
      expect(end!.completeness).toBe('complete')
    })

    it('and the next, small, command is unaffected', () => {
      expect(spooled('echo still-recorded')?.exit_code).toBe(0)
    })
  })

  describe('while a project is open and RedLog is running', () => {
    let collector: Awaited<ReturnType<typeof startCollector>>
    let run: Awaited<ReturnType<typeof runZsh>>
    const token = 'large-body-token'

    beforeAll(async () => {
      collector = await startCollector(token)
      run = await runZsh(target!, {
        rc: `${RC}source ${hookPath(target!, 'shell-zsh-hook.zsh')}`,
        commands: COMMANDS,
        redlog: { port: collector.port, token },
        timeoutSeconds: 90,
        totalTimeoutSeconds: 300
      })
    }, 600_000)
    afterAll(async () => { await collector?.close() })

    it('ran', () => {
      expect(run.ok, run.error).toBe(true)
    })

    // What reached RedLog plus what the relay says it dropped is what the
    // command wrote. `b-both` writes 123,890 bytes to each of stdout and
    // stderr: one merged stream of 247,780 since #849. On 2026-12-01 this Mac sent 172,840 of the 228,894 bytes
    // and counted 56,054 dropped; that some are dropped at all is a defect of
    // its own and is not what this holds.
    it.each([
      ['sh $HOME/b-230k.sh', 228_894],
      ['sh $HOME/b-both.sh', 247_780],
      ['sh $HOME/b-4m.sh', 4_088_895]
    ])('%s: the counts, the exit code, and every byte accounted for', (command, stdoutBytes) => {
      const end = endOf(collector.events, command)
      expect(end, 'command_end never arrived').toBeTruthy()
      expect(end).toMatchObject({ exit_code: 0, stdout_bytes: stdoutBytes, stdout_stderr: 'merged', output_streamed: true })
      expect(Object.keys(end!).filter((k) => k.startsWith('stderr'))).toEqual([])
      // The body is not in command_end, and command_end does not claim it is.
      expect(end!.stdout).toBeUndefined()
      expect(end!.completeness).toBe('partial')

      const outputs = outputsOf(collector.events, end!.command_id)
      const final = outputs.find((o) => o.final === true)
      expect(final, 'no final output record').toBeTruthy()
      const sent = outputs.reduce((n, o) => n + (o.final === true ? 0 : Number(o.bytes ?? 0)), 0)
      expect(sent + Number(final!.dropped_bytes) + Number(final!.over_cap_bytes)).toBe(stdoutBytes)
      // Every chunk, the final one included, says what it is.
      for (const o of outputs) {
        expect(o.stdout_stderr, JSON.stringify(o).slice(0, 200)).toBe('merged')
        expect(o.stream).toBe('merged')
        expect(Object.keys(o).filter((k) => k.startsWith('stderr'))).toEqual([])
      }
      // A record that dropped bytes says so.
      expect(final!.truncated).toBe(Number(final!.dropped_bytes) + Number(final!.over_cap_bytes) > 0)
    })

    it('and the next, small, command is unaffected', () => {
      const end = endOf(collector.events, 'echo still-recorded')
      expect(end).toMatchObject({ exit_code: 0, stdout: 'still-recorded\n', completeness: 'complete' })
    })
  })
})
