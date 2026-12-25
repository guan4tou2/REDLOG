import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import { runZsh, startCollector, hookPath, type ShellTarget, type CapturedEvent } from './helpers/zsh-pty'

// Split from bash-auto-capture.pty.test.ts so that a worker runs it beside
// the other parts instead of after them: a relay that never hands over its ptys costs the hook's five-second wait on every command, on purpose.
// The adapter and the harness are the same; see that file's header.

const target: ShellTarget = { prefix: [], toShellPath: (p) => p, label: 'local bash' }
const listen = requires('listen')
const describeShell = process.platform === 'win32' ? describe.skip : listen.describe

const events = (all: CapturedEvent[], subtype: string, match: string): CapturedEvent[] =>
  all.filter((e) => e.agentType === 'shell'
    && e.data.subtype === subtype
    && String(e.data.command ?? '').includes(match))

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
