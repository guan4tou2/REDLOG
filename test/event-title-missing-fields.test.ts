import { describe, expect, it } from 'vitest'
import { eventTitle } from '../src/renderer/src/lib/eventTitle'
import zhTW from '../src/renderer/src/i18n/zh-TW.json'
import type { RedLogEvent } from '../src/core/db/events'

const shell = (data: Record<string, unknown>): RedLogEvent => ({
  id: 'e1', timestamp: 1, engagementId: 'eng', sessionId: 's', operatorId: 'op-1', agentType: 'shell',
  hostname: 'h', sourceIP: null, targetId: null, data, createdAt: 1
})

// A shell row's fields are whatever its producer sent: the local API and
// plugins can post a command row without `command` or `exit_code`. Once the
// housekeeping rule stopped hiding such a row (spec 038), it reaches the
// Timeline, and its title must neither throw nor print "undefined".
describe('a shell command row missing its fields', () => {
  for (const data of [
    { subtype: 'command_start' },
    { subtype: 'command_end' },
    { subtype: 'command_end', command: 'nmap -sV 10.0.0.5' }
  ]) {
    it(`still has a title: ${JSON.stringify(data)}`, () => {
      expect(eventTitle(shell(data))).not.toMatch(/undefined/)
    })
  }

  it('keeps what was recorded', () => {
    expect(eventTitle(shell({ subtype: 'command_end', command: 'id', exit_code: 1 }))).toBe('$ id → exit 1')
    expect(eventTitle(shell({ subtype: 'command_start', command: 'whoami' }))).toBe('$ whoami')
  })
})

// #290: a session recovered after a crash did not close; titling it
// "terminal closed" reads as a normal end. It says the recording was
// interrupted, and a command it left open says so too.
describe('a terminal recording the app never closed', () => {
  it('reads as interrupted, not closed', () => {
    expect(eventTitle(shell({ subtype: 'session_end', source: 'builtin-terminal', reason: 'recovered-orphan', recovered: true, exitCode: null })))
      .toBe('▪ terminal recording interrupted (app did not close it)')
  })

  it('names the command it left open as interrupted', () => {
    expect(eventTitle(shell({ subtype: 'command_boundary', source: 'builtin-terminal', reason: 'recovered-orphan', command_id: 'c1' })))
      .toBe('$ command interrupted: recording ended without its result')
  })

  // The shell went on recording; only this command's result went unseen.
  // "Recording ended" would be false (#36, ruling 55).
  it('does not call a result the hook did not see an interruption', () => {
    expect(eventTitle(shell({ subtype: 'command_boundary', source: 'builtin-terminal', reason: 'prompt-command-replaced', command_id: 'c1' })))
      .toBe('$ command result not seen: PROMPT_COMMAND was replaced')
  })

  it('still reads a normal close as closed', () => {
    expect(eventTitle(shell({ subtype: 'session_end', source: 'builtin-terminal', reason: 'shell-exited', exitCode: 0 }))).toBe('▪ terminal closed (exit 0)')
  })
})

// Stitch audit 2026-11-08: RedLog's own state changes headed the activity log
// as raw `system: ip_verdict`, `system: opsec_airgap`, `system: http_proxy_started`.
describe('system event titles', () => {
  const sys = (data: Record<string, unknown>): RedLogEvent => ({
    id: 's1', timestamp: 1, engagementId: 'eng', sessionId: 's', operatorId: 'op-1', agentType: 'system',
    hostname: 'h', sourceIP: null, targetId: null, data, createdAt: 1
  } as RedLogEvent)

  it('names the state changes instead of printing the subtype', () => {
    const titles = [
      eventTitle(sys({ subtype: 'http_proxy_started', proxy: 'http://127.0.0.1:6661' })),
      eventTitle(sys({ subtype: 'http_proxy_stopped' })),
      eventTitle(sys({ subtype: 'opsec_airgap', enabled: true })),
      eventTitle(sys({ subtype: 'opsec_airgap', enabled: false })),
      eventTitle(sys({ subtype: 'ip_verdict', ip_verdict_kind: 'exposed' })),
      eventTitle(sys({ subtype: 'ip_verdict', ip_verdict_kind: 'off_profile' })),
      eventTitle(sys({ subtype: 'session_start' }))
    ]
    for (const title of titles) expect(title).not.toMatch(/^system:/)
    expect(titles[0]).toContain('127.0.0.1:6661')
    expect(titles[2]).not.toBe(titles[3])
    expect(titles[4]).not.toBe(titles[5])
  })

  it('titles a byte-only pause gap in bytes', () => {
    expect(eventTitle(sys({ subtype: 'capture_gap', agent: 'codex', skipped_units: 0, skipped_bytes: 42 })))
      .toBe('[gap] codex recording paused, 42 transcript bytes omitted')
  })

  it('titles a stored presumed_safe verdict as unknown, the same as the IP card', () => {
    expect(eventTitle(sys({ subtype: 'ip_verdict', ip_verdict_kind: 'presumed_safe' })))
      .toBe(eventTitle(sys({ subtype: 'ip_verdict', ip_verdict_kind: 'unknown' })))
  })

  it('still says it is a system event when the subtype has no title', () => {
    expect(eventTitle(sys({ subtype: 'something_new' }))).toMatch(/something_new/)
    expect(eventTitle(sys({ subtype: 'something_new' }))).not.toMatch(/^system:/)
  })
})

// Spec 077 FR-002: the operator's own decision about what leaves the app is a
// `system:delivery_mark` row. Its title says which decision it was, in both
// locales, and nothing about the rows it covers — the selector is the
// operator's search, and the mark is always delivered.
describe('a delivery mark', () => {
  const mark = (decision: unknown): RedLogEvent => ({
    id: 'd1', timestamp: 1, engagementId: 'eng', sessionId: 's', operatorId: 'op-1', agentType: 'system',
    hostname: 'h', sourceIP: null, targetId: null, createdAt: 1,
    data: { subtype: 'delivery_mark', v: 1, decision, reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } }
  } as RedLogEvent)

  const zh = (key: string): string => (zhTW as Record<string, string>)[key] ?? key

  it('says which decision it was, in English', () => {
    expect(eventTitle(mark('withhold'))).toBe('Excluded from delivery')
    expect(eventTitle(mark('deliver'))).toBe('Included in delivery')
    expect(eventTitle(mark('clear'))).toBe('Delivery mark withdrawn')
  })

  it('says which decision it was, in zh-TW', () => {
    expect(eventTitle(mark('withhold'), zh)).toBe('已標為不納入交付')
    expect(eventTitle(mark('deliver'), zh)).toBe('已標為交付')
    expect(eventTitle(mark('clear'), zh)).toBe('已撤回交付標記')
  })

  it('takes the system fallback for a decision it has no word for', () => {
    // `eventTitle.systemOther` names the subtype, as it does for any `system`
    // row without a branch of its own — not the decision, which is not a word
    // this build knows.
    expect(eventTitle(mark('something_new'))).toBe('System event: delivery_mark')
    expect(eventTitle(mark(undefined))).toBe('System event: delivery_mark')
  })

  it('does not print the selector', () => {
    for (const decision of ['withhold', 'deliver', 'clear']) {
      expect(eventTitle(mark(decision))).not.toContain('e-1')
    }
  })
})
