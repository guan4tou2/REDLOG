// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { aiState, browserState, commandsState, day0Done, type CommandsSignals } from '../src/renderer/src/lib/day0'
import { day0Key, formatDay0Choices, parseDay0Choices, readDay0Choices, writeDay0Choices } from '../src/renderer/src/lib/day0Store'
import type { HttpStepProgress } from '../src/renderer/src/components/HttpCaptureStep'

const none: CommandsSignals = { verified: false, readFailed: false, preflightFailed: false, blocked: false, working: false, attempted: false, timedOut: false }
const http = (p: Partial<HttpStepProgress>): HttpStepProgress => ({ proxy: 'stopped', error: null, busy: false, started: false, timedOut: false, verified: false, trustVerified: false, ...p })

describe('the Commands card (UI v2 §11)', () => {
  it.each([
    [{}, 'unset'],
    [{ attempted: true }, 'waiting'],
    [{ attempted: true, timedOut: true }, 'timeout'],
    [{ working: true }, 'working'],
    [{ blocked: true }, 'failed'],
    [{ preflightFailed: true }, 'failed'],
    [{ readFailed: true }, 'failed'],
    [{ verified: true, readFailed: true, timedOut: true }, 'verified'],
    [{ working: true, blocked: true }, 'working']
  ] as const)('%o is %s', (s, state) => {
    expect(commandsState({ ...none, ...s })).toBe(state)
  })
})

describe('the Browser card', () => {
  it.each([
    [null, 'unset'],
    [http({}), 'unset'],
    [http({ proxy: 'starting' }), 'working'],
    [http({ busy: true }), 'working'],
    [http({ proxy: 'running' }), 'waiting'],
    [http({ proxy: 'running', started: true }), 'waiting'],
    [http({ proxy: 'running', started: true, timedOut: true }), 'timeout'],
    [http({ proxy: 'failed', error: 'port in use' }), 'failed'],
    [http({ proxy: 'unavailable' }), 'failed'],
    [http({ error: 'mitmdump' }), 'failed'],
    [http({ proxy: 'running', verified: true }), 'verified']
  ] as const)('%o is %s', (p, state) => {
    expect(browserState(p)).toBe(state)
  })
  it('is not verified by a running proxy alone: setup is waiting for data', () => {
    expect(browserState(http({ proxy: 'running', started: true }))).toBe('waiting')
  })
})

describe('the AI card', () => {
  it('is verified only by an agent event, and failed when the read failed', () => {
    expect(aiState({ verified: false, readFailed: false })).toBe('unset')
    expect(aiState({ verified: true, readFailed: true })).toBe('verified')
    expect(aiState({ verified: false, readFailed: true })).toBe('failed')
  })

  it('waits for data once an agent capture is set up (#397 review)', () => {
    expect(aiState({ verified: false, readFailed: false, configured: true })).toBe('waiting')
    expect(aiState({ verified: true, readFailed: false, configured: true })).toBe('verified')
    expect(aiState({ verified: false, readFailed: true, configured: true })).toBe('failed')
  })
})

describe('when the Feed leaves the cards', () => {
  it('needs every card verified or put off', () => {
    expect(day0Done({ commands: 'verified', browser: 'waiting', ai: 'unset' }, [])).toBe(false)
    expect(day0Done({ commands: 'verified', browser: 'waiting', ai: 'unset' }, ['browser'])).toBe(false)
    expect(day0Done({ commands: 'verified', browser: 'waiting', ai: 'unset' }, ['browser', 'ai'])).toBe(true)
    expect(day0Done({ commands: 'failed', browser: 'verified', ai: 'verified' }, [])).toBe(false)
  })
})

describe('the stored choices', () => {
  it('read only known cards and set flags, and survive a malformed value', () => {
    expect(parseDay0Choices(null)).toEqual({ later: [], done: false, reopened: false })
    expect(parseDay0Choices('{')).toEqual({ later: [], done: false, reopened: false })
    expect(parseDay0Choices('ai,nope,commands|yes|1')).toEqual({ later: ['commands', 'ai'], done: false, reopened: true })
    const c = { later: ['ai', 'browser'] as const, done: true, reopened: false }
    expect(parseDay0Choices(formatDay0Choices({ ...c, later: [...c.later] }))).toEqual({ later: ['browser', 'ai'], done: true, reopened: false })
  })
})

describe('a refused write still keeps the choice for the session (#397 review)', () => {
  it('reads back what localStorage would not store', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError') })
    try {
      writeDay0Choices('private-project', { later: ['ai'], done: false, reopened: false })
      expect(readDay0Choices('private-project').later).toEqual(['ai'])
    } finally { set.mockRestore() }
    // Stored again, the store is the answer.
    writeDay0Choices('private-project', { later: [], done: true, reopened: false })
    expect(readDay0Choices('private-project').done).toBe(true)
    expect(localStorage.getItem(day0Key('private-project'))).not.toBeNull()
  })
})
