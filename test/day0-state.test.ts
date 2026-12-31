// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { aiState, browserState, carriesOutput, commandsState, type CommandsSignals } from '../src/renderer/src/lib/day0'
import { day0Key, formatDay0Choices, parseDay0Choices, _readDay0Choices, writeDay0Choices } from '../src/renderer/src/lib/day0Store'
import type { HttpStepProgress } from '../src/renderer/src/components/HttpCaptureStep'

const none: CommandsSignals = { verified: false, readFailed: false, preflightFailed: false, blocked: false, working: false, attempted: false, timedOut: false }
const http = (p: Partial<HttpStepProgress>): HttpStepProgress => ({ proxy: 'stopped', error: null, missing: false, busy: false, started: false, timedOut: false, verified: false, trustVerified: false, ...p })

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

describe('browser traffic is not HTTPS verified', () => {
  it.each([
    [null, 'recorded'],
    [http({ proxy: 'running' }), 'recorded'],
    [http({ proxy: 'running', started: true, timedOut: true }), 'recorded'],
    [http({ proxy: 'running', verified: true }), 'verified'],
    // Earlier traffic does not hide that the proxy is down now.
    [http({ proxy: 'failed', error: 'port in use' }), 'failed']
  ] as const)('%o with traffic is %s', (p, state) => {
    expect(browserState(p, true)).toBe(state)
  })
})

describe('a command recorded is not its output recorded', () => {
  const shell = (data: Record<string, unknown>) => ({ agentType: 'shell', data }) as never
  it('counts inline output and saved output, on either stream', () => {
    expect(carriesOutput(shell({ subtype: 'command_end', stdout: 'uid=0' }))).toBe(true)
    expect(carriesOutput(shell({ subtype: 'command_end', stderr: 'denied' }))).toBe(true)
    expect(carriesOutput(shell({ subtype: 'command_end', stdout_ref: { sha256: 'x' } }))).toBe(true)
  })
  it('does not count a bare command, blank output, or another source', () => {
    expect(carriesOutput(shell({ subtype: 'command_end', command: 'id', exit_code: 0 }))).toBe(false)
    expect(carriesOutput(shell({ stdout: ' \n', stdout_ref: null }))).toBe(false)
    expect(carriesOutput({ agentType: 'agent', data: { stdout: 'x' } } as never)).toBe(false)
  })
})

describe('the stored choice', () => {
  it('survives a round trip, and anything else says nothing', () => {
    const none = { done: false, reopened: false }
    // The last one is what 0.20.0-rc wrote: its flags must not be read shifted.
    for (const value of [null, '', '{', 'yes|1', 'commands,browser,ai|1|0']) expect(parseDay0Choices(value), String(value)).toEqual(none)
    for (const c of [none, { done: true, reopened: false }, { done: false, reopened: true }]) expect(parseDay0Choices(formatDay0Choices(c))).toEqual(c)
  })
})

describe('a refused write still keeps the choice for the session (#397 review)', () => {
  it('reads back what localStorage would not store', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError') })
    try {
      writeDay0Choices('private-project', { done: true, reopened: false })
      expect(_readDay0Choices('private-project').done).toBe(true)
    } finally { set.mockRestore() }
    // Stored again, the store is the answer.
    writeDay0Choices('private-project', { done: false, reopened: true })
    expect(_readDay0Choices('private-project')).toEqual({ done: false, reopened: true })
    expect(localStorage.getItem(day0Key('private-project'))).not.toBeNull()
  })
})
