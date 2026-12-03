import { describe, expect, it } from 'vitest'
import { withoutBashSetpgidLine, withoutBashSetpgidLineInSpooledEvents, withoutBashSetpgidLineInSteps, type ZshReport } from './helpers/zsh-pty'

// bash 3.2 on macOS prints one line of its own on a pty now and then, and it
// lands inside whichever step was running. The PTY files compare a step's whole
// output, so the line has to come out before the comparison — and only that
// line: a real `bash: ...` error in the same output must still be there.
const LINE = 'bash: child setpgid (50003 to 50003): Operation not permitted'

describe('withoutBashSetpgidLine', () => {
  it('removes that one line wherever it sits, and nothing else', () => {
    // At the start, in the middle, at the end — the three places it has landed.
    expect(withoutBashSetpgidLine(`${LINE}\n1`)).toBe('1')
    expect(withoutBashSetpgidLine(`a\n${LINE}\nb`)).toBe('a\nb')
    expect(withoutBashSetpgidLine(`a\n${LINE}`)).toBe('a')
    expect(withoutBashSetpgidLine(LINE)).toBe('')

    // Two of them in one step, and a different pair of pids.
    expect(withoutBashSetpgidLine(`${LINE}\na\nbash: child setpgid (7 to 7): Operation not permitted\nb`))
      .toBe('a\nb')

    // bash prints the tail through sys_error, so it is the errno text and not
    // always EPERM. Any of them is bash's line and comes out.
    expect(withoutBashSetpgidLine(`a\nbash: child setpgid (7 to 7): Permission denied\nb`)).toBe('a\nb')

    // Every other line survives, including a real error that starts the same way.
    // These three are not bash's message: no `child setpgid`, or not bash.
    const kept = [
      'bash: line 1: nosuchcommand: command not found',
      'bash: setpgid: Operation not permitted',
      'python3: child setpgid (1 to 1): Operation not permitted',
      '1'
    ].join('\n')
    expect(withoutBashSetpgidLine(kept)).toBe(kept)
    expect(withoutBashSetpgidLine(`${LINE}\n${kept}`)).toBe(kept)

    // An output without the line comes back unchanged, byte for byte.
    expect(withoutBashSetpgidLine('')).toBe('')
    expect(withoutBashSetpgidLine('one\ntwo\n')).toBe('one\ntwo\n')
  })

  it('takes it out of every step of a report, and leaves raw and transcript whole', () => {
    const report: ZshReport = {
      ok: true,
      marker: 'READY',
      exit_code: 0,
      elapsedMs: 1234,
      transcript: `$ echo one\n${LINE}\none\n$ echo two\ntwo\n`,
      steps: [
        { command: 'echo one', output: `${LINE}\none\n`, ms: 12, prompt_ms: 9, raw: `${LINE}\r\none\r\n` },
        { command: 'echo two', output: 'two\n', ms: 7, prompt_ms: 5 }
      ]
    }
    const cleaned = withoutBashSetpgidLineInSteps(report)

    expect(cleaned.steps.map((s) => s.output)).toEqual(['one\n', 'two\n'])
    // The bytes the terminal was sent, and what a failing test prints, keep the
    // line: a reader of the failure still sees what bash did.
    expect(cleaned.steps[0].raw).toBe(report.steps[0].raw)
    expect(cleaned.transcript).toBe(report.transcript)
    expect(cleaned.transcript).toContain(LINE)
    // Everything else is the value it was.
    expect(cleaned).toEqual({
      ...report,
      steps: [{ ...report.steps[0], output: 'one\n' }, report.steps[1]]
    })

    // A report that never met the line comes back equal.
    const quiet: ZshReport = { ...report, transcript: '$ echo one\none\n', steps: [report.steps[1]] }
    expect(withoutBashSetpgidLineInSteps(quiet)).toEqual(quiet)
  })

  it('takes it out of what the hook recorded, and leaves every other field of an event', () => {
    const report: ZshReport = {
      ok: true,
      marker: 'READY',
      elapsedMs: 1,
      transcript: '',
      steps: [],
      spooledEvents: [
        { subtype: 'command_start', command: 'echo one' },
        { subtype: 'command_end', command: 'echo one', stdout: `${LINE}\none\n`, stderr: `${LINE}\r\n`, exit_code: 0, text: LINE },
        { subtype: 'command_end', command: 'echo two', stdout: 'two\n', exit_code: 0 }
      ]
    }
    const cleaned = withoutBashSetpgidLineInSpooledEvents(report)

    // Only `stdout` and `stderr`: `text` here stands for any other field that
    // happens to hold the same words.
    expect(cleaned.spooledEvents).toEqual([
      report.spooledEvents![0],
      { ...report.spooledEvents![1], stdout: 'one\n', stderr: '' },
      report.spooledEvents![2]
    ])
    // The report it was given is not written to.
    expect(report.spooledEvents![1].stdout).toBe(`${LINE}\none\n`)

    // A report with no spool is the same report, not a copy.
    const bare: ZshReport = { ...report, spooledEvents: undefined }
    expect(withoutBashSetpgidLineInSpooledEvents(bare)).toBe(bare)
  })
})
