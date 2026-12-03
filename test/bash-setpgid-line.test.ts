import { describe, expect, it } from 'vitest'
import { withoutBashSetpgidLine } from './helpers/zsh-pty'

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
})
