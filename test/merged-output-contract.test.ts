import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/core/sanitize', () => ({ getSanitizedFields: vi.fn(() => ({})) }))
vi.mock('../src/core/scope-sanitize', async () => {
  const actual = await vi.importActual<typeof import('../src/core/scope-sanitize')>('../src/core/scope-sanitize')
  return {
    ...actual,
    isOutOfScope: vi.fn((targetId: string | null, scope: { targets: string[] } | undefined) => !!scope && !!targetId && !scope.targets.includes(targetId))
  }
})

import { mergedOutput, commandOutputState, capturedContentIsPartial } from '../src/core/content-contract'
import { redactEventForExport } from '../src/core/redact-export'
import { redactFields, DEFAULT_RULES } from '../src/core/redaction'
import { summarizeLateOutput } from '../src/renderer/src/lib/lateOutput'
import { buildCard } from '../src/renderer/src/lib/timelineCard'
import type { RedLogEvent } from '../src/core/db/events'

// A new auto-relay row carries one merged terminal stream in `stdout`, marked
// `stdout_stderr: "merged"`, with no stderr fields. A row without the marker
// is read as before (#849).

const ev = (data: Record<string, unknown>, targetId: string | null = '10.0.0.1'): RedLogEvent =>
  ({ id: 'e1', agentType: 'shell', timestamp: 1_700_000_000_000, targetId, operatorId: 'op', data } as RedLogEvent)
const t = (k: string): string => k
const ctx = { t, titleOf: () => 'title', pluginTypes: [], withStdout: true }

describe('mergedOutput', () => {
  it('is true only for the marker value', () => {
    expect(mergedOutput({ stdout_stderr: 'merged' })).toBe(true)
    expect(mergedOutput({ stdout: 'a', stderr: 'b' })).toBe(false)
    expect(mergedOutput({ stdout_stderr: 'split' })).toBe(false)
    expect(mergedOutput({ stdout_stderr: true })).toBe(false)
    expect(mergedOutput({})).toBe(false)
    expect(mergedOutput(undefined)).toBe(false)
  })
})

describe('late output summary', () => {
  it('marks merged chunks and keeps the text in stdout', () => {
    const s = summarizeLateOutput([
      { data: { seq: 1, late: true, stream: 'merged', stdout_stderr: 'merged', stdout: 'a\n' } },
      { data: { seq: 2, late: true, final: true, stdout_stderr: 'merged', late_bytes: 2 } }
    ])
    expect(s).toMatchObject({ merged: true, stdout: 'a\n', stderr: '', state: 'done' })
  })
  it('does not mark unmarked chunks, which keep two streams', () => {
    const s = summarizeLateOutput([
      { data: { seq: 1, late: true, stdout: 'a\n' } },
      { data: { seq: 2, late: true, stderr: 'b\n' } }
    ])
    expect(s).toMatchObject({ merged: false, stdout: 'a\n', stderr: 'b\n' })
  })
})

describe('timeline card', () => {
  it('marks the stdout summary of a merged row', () => {
    const c = buildCard(ev({ subtype: 'command_end', command: 'x', stdout: 'a\nb\n', stdout_stderr: 'merged' }), ctx)
    expect(c.stdout).toBe('a\nb\n')
    expect(c.merged).toBe(true)
  })
  it('does not mark an unmarked row, with or without stderr', () => {
    expect(buildCard(ev({ subtype: 'command_end', command: 'x', stdout: 'a\n', stderr: 'b\n' }), ctx).merged).toBeUndefined()
    expect(buildCard(ev({ subtype: 'command_end', command: 'x', stdout: 'a\n' }), ctx).merged).toBeUndefined()
  })
})

describe('shared state functions read a marked row as they read stdout', () => {
  it('a marked row with text is inline; with only a ref, saved; truncated is partial', () => {
    expect(commandOutputState({ stdout: 'a', stdout_stderr: 'merged' })).toBe('inline')
    expect(commandOutputState({ stdout: '', stdout_ref: { sha256: 'x' }, stdout_stderr: 'merged' })).toBe('saved')
    expect(commandOutputState({ stdout: '', stdout_bytes: 0, output_disposition: 'captured', completeness: 'complete', stdout_stderr: 'merged' })).toBe('empty')
    expect(capturedContentIsPartial({ stdout: 'a', stdout_truncated: true, stdout_stderr: 'merged' })).toBe(true)
  })
})

describe('a marked row is masked and exported as an unmarked row with the same stdout', () => {
  const base = { subtype: 'command_end', command: 'x', stdout: 'password=hunter2\n', stdout_bytes: 17, stdout_ref: { sha256: 'abc', file: 'abc.body', size: 17, encoding: 'text' }, exit_code: 0 }
  const scope = { targets: ['10.0.0.9'] }
  const strip = (e: RedLogEvent | null): Record<string, unknown> => { const { stdout_stderr: _m, ...rest } = e!.data; return rest }

  it('out-of-scope masking and ref dropping are the same', () => {
    const plain = redactEventForExport(ev(base), { scope })
    const marked = redactEventForExport(ev({ ...base, stdout_stderr: 'merged' }), { scope })
    expect(plain!.data.stdout).not.toBe(base.stdout)
    expect(plain!.data.stdout_ref).toBeUndefined()
    expect(strip(marked)).toEqual(strip(plain))
    expect(marked!.data.stdout_stderr).toBe('merged')
  })
  it('in-scope export passes the row through unchanged', () => {
    const marked = redactEventForExport(ev({ ...base, stdout_stderr: 'merged' }), { scope: { targets: ['10.0.0.1'] } })
    expect(marked!.data).toEqual({ ...base, stdout_stderr: 'merged' })
  })
  it('secret redaction records the same spans on stdout', () => {
    const rules = { ...DEFAULT_RULES, denylist: ['hunter2'] }
    const plain = redactFields({ ...base }, ['stdout', 'stderr'], rules)
    const marked = redactFields({ ...base, stdout_stderr: 'merged' }, ['stdout', 'stderr'], rules)
    expect((plain.redactions as unknown[]).length).toBeGreaterThan(0)
    expect(marked.redactions).toEqual(plain.redactions)
  })
})
