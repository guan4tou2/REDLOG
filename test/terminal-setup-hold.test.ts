// A freshly spawned pane draws nothing until RedLog's own setup line has been
// cleared (display only: the recording and the PTY are not touched here).

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSetupHold, SETUP_HOLD_LIMIT_MS, SETUP_HOLD_MAX_CHARS } from '../src/renderer/src/lib/terminalSetupHold'

const SETUP = ' source "/x/hooks/shell-zsh-hook.zsh" >/dev/null 2>&1; clear\r\n'
const CLEAR = '\x1b[H\x1b[2J'

let drawn: string[]
let acked: number
let hold: ReturnType<typeof createSetupHold>
beforeEach(() => {
  vi.useFakeTimers()
  drawn = []; acked = 0
  hold = createSetupHold({
    write: (data, done) => { drawn.push(data); done?.() },
    ack: (n) => { acked += n }
  })
})
afterEach(() => { hold.dispose(); vi.useRealTimers() })
const text = (): string => drawn.join('')

it('draws nothing before the clear, then the clear and what follows; every byte is acknowledged', () => {
  const total = [SETUP, CLEAR, 'prompt % ']
  total.forEach((c) => hold.push(c))
  expect(text()).toBe(CLEAR + 'prompt % ')
  expect(acked).toBe(total.join('').length)
})

it('matches the clear macOS and Linux ncurses print (3J, H, 2J)', () => {
  hold.push(SETUP); hold.push('\x1b[3J\x1b[H\x1b[2J'); hold.push('% ')
  expect(text()).toBe('\x1b[3J\x1b[H\x1b[2J% ')
})

it('a clear split across two chunks still ends the hold', () => {
  hold.push(SETUP); hold.push('\x1b[H\x1b['); expect(text()).toBe('')
  hold.push('2J'); hold.push('prompt % ')
  expect(text()).toBe('\x1b[H\x1b[2J' + 'prompt % ')
  expect(acked).toBe((SETUP + '\x1b[H\x1b[' + '2J' + 'prompt % ').length)
})

it('no clear within the limit: everything is drawn once, in order, and later data is not held', () => {
  hold.push(SETUP); hold.push('prompt % ')
  expect(text()).toBe('')
  vi.advanceTimersByTime(SETUP_HOLD_LIMIT_MS - 1)
  expect(text()).toBe('')
  vi.advanceTimersByTime(1)
  expect(text()).toBe(SETUP + 'prompt % ')
  hold.push('next'); hold.push(CLEAR)
  expect(text()).toBe(SETUP + 'prompt % ' + 'next' + CLEAR)
  vi.advanceTimersByTime(SETUP_HOLD_LIMIT_MS * 3)
  expect(text()).toBe(SETUP + 'prompt % ' + 'next' + CLEAR)
})

it('release() draws what is held in order and stops holding', () => {
  hold.push('a'); hold.push('b')
  hold.release()
  expect(text()).toBe('ab')
  hold.release(); hold.push('c')
  expect(text()).toBe('abc')
})

it('data after the first clear is drawn as it comes, including a later clear', () => {
  hold.push(SETUP + CLEAR + '% ')
  expect(text()).toBe(CLEAR + '% ')
  hold.push('ls\r\n'); hold.push(CLEAR + '% ')
  expect(text()).toBe(CLEAR + '% ' + 'ls\r\n' + CLEAR + '% ')
})

it('a flood that never clears is released at the size cap, not held', () => {
  hold.push('x'.repeat(SETUP_HOLD_MAX_CHARS + 1))
  expect(text().length).toBe(SETUP_HOLD_MAX_CHARS + 1)
})
