import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import { findShellTarget, runZsh, startCollector, hookPath, type ShellTarget, type CapturedEvent } from './helpers/zsh-pty'

// Spec 052 T045, SC-002 / SC-003: a scripted engagement of at least a hundred
// commands, every one recorded, none prefixed.
//
// The other pty suites run a handful of commands each, which is the right size
// for asking "does this behaviour work". It is the wrong size for asking "does
// it keep working": whatever leaks a descriptor, loses a race at the end of a
// command, or misorders a pair shows up once in fifty and never in five. A
// hundred is also the only place the cost of the relay is visible, because it
// is paid on every command.
//
// WHY A DRIVER AND NOT A SCRIPT. `preexec` fires once per line an operator
// types into an interactive shell. A `for` loop is one command, `source file`
// is one command, and a multi-line paste into zsh 5.9 becomes one buffer — so
// none of those can put a hundred commands through the adapter. The pty driver
// types them one at a time, which is the only honest way to measure this.
//
// Every command carries its own number, so each can be matched back to its
// record individually. Counting rows would pass with fifty duplicated and
// fifty missing.
//
// Slow on a Windows host: through WSL each relayed command costs a few
// seconds, so this is opt-in there (REDLOG_PTY_SC=1). On native Linux — CI —
// it runs by default.

const target: ShellTarget | null = findShellTarget()
const enabled = !!target && (target.prefix.length === 0 || process.env.REDLOG_PTY_SC === '1')
const listen = requires('listen')
const describeShell = enabled ? listen.describe : describe.skip

const COUNT = 100

interface Planned {
  n: number
  command: string
  /** what a reader of the record should be able to find */
  stdout?: string
  exit: number
  disposition: 'captured' | 'redirected'
  /** printed only after the relay's one second, so it must be streamed */
  streamed?: boolean
}

/** Ten shapes, cycled — so the engagement is not a hundred copies of `echo`. */
function plan(n: number): Planned {
  switch (n % 10) {
    case 0: return { n, command: `echo engage-${n}`, stdout: `engage-${n}`, exit: 0, disposition: 'captured' }
    case 1: return { n, command: `printf 'line-a-${n}\\nline-b-${n}\\n'`, stdout: `line-b-${n}`, exit: 0, disposition: 'captured' }
    // `: ${n}` is a no-op that exists only to make the line unique. Without it
    // `exit ${n % 7}` repeats (2 and 72 are both `exit 2`), and a test that
    // matches rows back by command text then sees two rows for one command.
    case 2: return { n, command: `sh -c ': ${n}; exit ${n % 7}'`, exit: n % 7, disposition: 'captured' }
    case 3: return { n, command: `echo piped-${n} | tr a-z A-Z`, stdout: `PIPED-${n}`, exit: 0, disposition: 'captured' }
    case 4: return { n, command: `echo to-file-${n} > $HOME/out-${n}.txt`, exit: 0, disposition: 'redirected' }
    // A builtin: it runs in the shell and not as a process, which is a
    // different path through the relay than every other line here. No `#`
    // comments anywhere in this table — they are not comments in an
    // interactive zsh unless INTERACTIVE_COMMENTS is set, so `cd /tmp # x`
    // is `cd` with three arguments.
    case 5: return { n, command: `cd /tmp && echo cd-${n}`, stdout: `cd-${n}`, exit: 0, disposition: 'captured' }
    case 6: return { n, command: `pwd && echo pwd-${n}`, stdout: `pwd-${n}`, exit: 0, disposition: 'captured' }
    // #849: stderr text lands in the merged `stdout`, so it is wanted there.
    case 7: return { n, command: `echo err-${n} >&2`, stdout: `err-${n}`, exit: 0, disposition: 'captured' }
    case 8: return { n, command: `seq 1 20 | tail -1 && echo tail-${n}`, stdout: `tail-${n}`, exit: 0, disposition: 'captured' }
    default: return { n, command: `echo   spaced   out   ${n}`, stdout: `spaced out ${n}`, exit: 0, disposition: 'captured' }
  }
}

// One more, after the hundred: output that starts after the relay has run for
// a second. The relay then streams it as `command_output` rows and leaves it
// out of the command_end (ForegroundOutput in redlog-relay.py). A slow runner
// can do the same to any line above (#25: `cd /tmp && echo cd-15` on CI), so
// the output a reader can find is the end's `stdout` or those rows.
const planned: Planned[] = [
  ...Array.from({ length: COUNT }, (_, i) => plan(i + 1)),
  { n: COUNT + 1, command: `sleep 1.2 && echo streamed-${COUNT + 1}`, stdout: `streamed-${COUNT + 1}`, exit: 0, disposition: 'captured', streamed: true }
]

describeShell(`a ${COUNT}-command engagement (${target?.label ?? 'no zsh reachable'})`, () => {
  let collector: Awaited<ReturnType<typeof startCollector>>
  let report: Awaited<ReturnType<typeof runZsh>>
  const token = 'engagement-token'

  beforeAll(async () => {
    collector = await startCollector(token)
    report = await runZsh(target!, {
      rc: `source ${hookPath(target!, 'shell-zsh-hook.zsh')}`,
      // Typed exactly as the operator types them. Nothing here says redlog-run.
      commands: planned.map((p) => p.command),
      redlog: { port: collector.port, token },
      // Per command, and for the whole thing — a hundred commands at the
      // relay's cost is minutes through WSL, and the default total would kill
      // the shell a quarter of the way through and call it a hang.
      timeoutSeconds: 60,
      totalTimeoutSeconds: 1500
    })
  }, 1_800_000)
  afterAll(async () => { await collector?.close() })

  const rowsFor = (command: string, subtype: string): CapturedEvent[] =>
    collector.events.filter((e) => e.agentType === 'shell'
      && e.data.subtype === subtype && e.data.command === command)
  // What a reader finds as the command's output: the end's own `stdout`, or,
  // when the relay streamed it, the `command_output` rows with its id, in order.
  const outputOf = (end: Record<string, unknown>): string => {
    if (end.output_streamed !== true) return String(end.stdout ?? '')
    return collector.events
      .filter((e) => e.data.subtype === 'command_output' && e.data.command_id === end.command_id)
      .sort((a, b) => Number(a.data.seq ?? 0) - Number(b.data.seq ?? 0))
      .map((e) => String(e.data.stdout ?? ''))
      .join('')
  }

  it('is a plan in which every line is different', () => {
    // Everything below matches a record back to a command by its text. If two
    // lines were the same, the test would report a product bug that is really
    // a planning one — which is exactly how this file's first run failed.
    const seen = new Set<string>()
    const repeated = planned.filter((p) => seen.size === seen.add(p.command).size).map((p) => p.command)
    expect(repeated).toEqual([])
  })

  it('ran every command to the end, in a shell that was still usable', () => {
    expect(report.ok, report.error).toBe(true)
    expect(report.steps).toHaveLength(planned.length)
  })

  it('recorded each of them, once, with the output it produced', () => {
    const problems: string[] = []
    for (const p of planned) {
      const starts = rowsFor(p.command, 'command_start')
      const ends = rowsFor(p.command, 'command_end')
      if (starts.length !== 1) problems.push(`#${p.n} ${p.command}: ${starts.length} command_start rows`)
      if (ends.length !== 1) { problems.push(`#${p.n} ${p.command}: ${ends.length} command_end rows`); continue }
      const end = ends[0].data
      if (end.exit_code !== p.exit) problems.push(`#${p.n}: exit ${String(end.exit_code)}, wanted ${p.exit}`)
      if (end.output_disposition !== p.disposition) {
        problems.push(`#${p.n}: ${String(end.output_disposition)}, wanted ${p.disposition}`)
      }
      const output = outputOf(end)
      if (p.stdout !== undefined && !output.includes(p.stdout)) {
        problems.push(`#${p.n}: stdout lost — wanted "${p.stdout}", got ${JSON.stringify(output)}`)
      }
      if (p.streamed && end.output_streamed !== true) {
        problems.push(`#${p.n}: not streamed, so this run did not test the streamed path`)
      }
      // Every relayed row says it is merged and has no stderr keys (#849).
      if (p.disposition === 'captured' && end.stdout_stderr !== 'merged') {
        problems.push(`#${p.n}: not marked merged: ${JSON.stringify(end.stdout_stderr)}`)
      }
      if (Object.keys(end).some((k) => k.startsWith('stderr'))) {
        problems.push(`#${p.n}: has stderr keys: ${Object.keys(end).filter((k) => k.startsWith('stderr')).join(',')}`)
      }
      if (end.exit_code !== p.exit || (p.stdout !== undefined && !output.includes(p.stdout))) {
        problems.push(`#${p.n}: terminal output ${JSON.stringify(report.steps[p.n - 1]?.output)}`)
        problems.push(`#${p.n}: end ${JSON.stringify(end)}`)
        problems.push(`#${p.n}: adjacent driver output ${JSON.stringify(report.steps.slice(Math.max(0, p.n - 2), p.n + 1))}`)
      }
      // The pair is correlated by the id the adapter minted, on both ends.
      if (starts[0] && starts[0].data.command_id !== end.command_id) {
        problems.push(`#${p.n}: command_start and command_end carry different ids`)
      }
    }
    // A sender started again mid-run waits for python3 at a prompt: said
    // with the problems, so a slow line can be traced to it.
    if (problems.length && report.senderRestarts?.length) {
      problems.unshift(`sender restarts: ${report.senderRestarts.join(' | ')}`)
    }
    // One list, so a failure says everything that went wrong rather than the
    // first thing — a hundred commands that fail in three different ways is a
    // different bug from one that fails once.
    expect(problems, problems.slice(0, 12).join('\n')).toEqual([])
  })

  it('never needed a prefix', () => {
    const prefixed = collector.events.filter((e) => /^\s*redlog-run\b/.test(String(e.data.command ?? '')))
    expect(prefixed, 'something was typed with redlog-run in front of it').toHaveLength(0)
    // …and every body in the record came from the automatic path, not from the
    // explicit wrapper that used to be the only way to get one.
    const withBody = collector.events.filter((e) => e.data.subtype === 'command_end' && e.data.stdout)
    for (const e of withBody) expect(e.data.captured_by, String(e.data.command)).toBe('auto-relay')
  })

  it('kept the commands in the order they were typed', () => {
    const order = collector.events
      .filter((e) => e.data.subtype === 'command_start')
      .map((e) => planned.findIndex((p) => p.command === e.data.command))
      .filter((i) => i >= 0)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('says what the relay costs, which is the number SC-001’s reader will want', () => {
    const times = report.steps.map((s) => s.ms ?? 0).sort((a, b) => a - b)
    const mean = Math.round(times.reduce((a, b) => a + b, 0) / times.length)
    const p95 = times[Math.floor(times.length * 0.95)]
    // Reported, not asserted. The bound that matters is "an operator does not
    // notice", which no CI machine can judge — but the number belongs in
    // verification.md rather than in somebody's memory of a slow afternoon.
    console.log(`[T045] ${COUNT} commands on ${target!.label}: mean ${mean} ms, p95 ${p95} ms, max ${times[times.length - 1]} ms, total ${report.elapsedMs} ms`)
    expect(times).toHaveLength(planned.length)
  })
})
