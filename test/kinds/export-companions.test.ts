import { describe, expect, it } from 'vitest'
import { rebuildBundleCompanions } from '../../src/core/bundle-companions'
import { kindsJsonFor } from '../../src/core/kinds/export'
import { validatePluginKind } from '../../src/core/kinds/plugin'
import { canonicalStringify } from '../../src/core/db/event-write'

describe('kinds.json from delivery rows (Spec 072 FR-061)', () => {
  it('writes each present kind once in byte-stable order and keeps undeclared roles null', () => {
    const rows = [
      { agentType: 'system', data: { subtype: 'recording_paused' } },
      { agentType: 'example', data: { subtype: 'signal', note: 'only event text' } },
      { agentType: 'marker', data: {} },
      { agentType: 'system', data: { subtype: 'recording_paused', command: 'personal value' } }
    ]
    const result = kindsJsonFor(rows, 1)
    expect(result).toBe(kindsJsonFor([...rows].reverse(), 1))
    const doc = JSON.parse(result)
    expect(result).toBe(canonicalStringify(doc) + '\n')
    expect(doc).toMatchObject({
      registryVersion: 1, projections: { intervals: 1 },
      kinds: [
        { id: 'example:signal', source: 'unregistered', role: null },
        { id: 'marker:', source: 'core', role: 'annotation' },
        { id: 'system:recording_paused', source: 'core', shape: 'start' }
      ]
    })
    expect(doc.intervals.find((item: { id: string }) => item.id === 'command').supersededBy)
      .toEqual(['shell:command_boundary', 'shell:session_end'])
    expect(result).not.toContain('only event text')
    expect(result).not.toContain('personal value')
  })

  it('uses the recorded plugin declaration, with core definitions taking precedence', () => {
    const custom = validatePluginKind('capture-adapter', { kind: 'example:signal', label: 'Probe', reader: 'packet-flow' })
    const core = validatePluginKind('capture-adapter', { kind: 'shell:command_end', label: 'Override', reader: 'image' })
    expect(custom.ok && custom.kind.reader).toBe('packet-flow')
    expect(core.ok && core.kind.reader).toBe('text-output')
    expect(validatePluginKind('capture-adapter', { kind: 'example:signal', label: 'Probe', reader: 'raw' }))
      .toEqual({ ok: false, reason: 'unknown-reader' })
    if (!custom.ok || !core.ok) throw new Error('fixture rejected')
    const doc = JSON.parse(kindsJsonFor([
      { agentType: 'shell', data: { subtype: 'command_end' } },
      { agentType: 'example', data: { subtype: 'signal' } },
      { agentType: 'agent', data: { subtype: 'future_turn' } }
    ], 1, new Map([[custom.kind.id, custom.kind], [core.kind.id, core.kind]])))
    expect(doc.kinds).toMatchObject([
      { id: 'agent:future_turn', source: 'core' },
      { id: 'example:signal', source: 'plugin:capture-adapter', role: 'effect' },
      { id: 'shell:command_end', source: 'core', role: 'action' }
    ])
  })
})

describe('portable intervals from delivery items (Spec 074 FR-049 and Spec 072 FR-062)', () => {
  const delivered = (id: string, timestamp: number, agentType: string, data: Record<string, unknown>,
    tier: 'chained' | 'logged' = 'chained', rowId = timestamp) => ({
    kind: 'row', reason: 'in-scope', redacted: true,
    row: { id, timestamp, rowId, tier, agentType, data, engagementId: 'engagement', sessionId: 'session' }
  } as const)

  it('uses masked data, omits both ends withheld from source and retains delivered references', () => {
    const intervals: unknown[] = []
    const start = delivered('kept-start', 11, 'shell', { subtype: 'command_start', command_id: 'cmd', terminal_id: 'kept-pane' })
    const target = delivered('kept-target', 17, 'system', { subtype: 'active_target_changed', active_target: '[MASKED]' })
    const orphanEnd = delivered('kept-end', 21, 'scanner', {
      subtype: 'http_response', flow_id: 'flow', _causes: ['withheld-start']
    }, 'logged')
    const withheld = { kind: 'stub', id: 'withheld-end', withheld: 'operator-excluded', hash: 'opaque', prevHash: 'opaque-prev' } as const
    const json = rebuildBundleCompanions([start, target, withheld, orphanEnd], row => intervals.push(row))
    expect(JSON.parse(json).kinds.map((item: { id: string }) => item.id)).toEqual([
      'scanner:http_response', 'shell:command_start', 'system:active_target_changed'
    ])
    expect(JSON.parse(json).intervals.find((item: { id: string }) => item.id === 'active-target')).toMatchObject({
      key: 'global', open: 'until-next-start', role: 'state',
      start: ['system:active_target_changed'], supersededBy: ['system:active_target_changed']
    })
    expect(intervals).toEqual([
      expect.objectContaining({ interval: 'http-flow', start_id: null, start_ts: null, end_id: 'kept-end' }),
      expect.objectContaining({ interval: 'command', start_id: 'kept-start', end_id: null, end_ts: null, end_basis: 'open' }),
      expect.objectContaining({ interval: 'active-target', value: '[MASKED]' })
    ])
    expect(JSON.stringify(intervals)).not.toContain('withheld')
  })

  it('takes the shared ordering across tiers and rejects unordered input before emitting rows', () => {
    const rows = [
      delivered('start', 7, 'shell', { subtype: 'command_start', command_id: 'cmd' }, 'logged', 1),
      delivered('end', 7, 'shell', { subtype: 'command_end', command_id: 'cmd' }, 'chained', 1)
    ]
    const intervals: unknown[] = []
    rebuildBundleCompanions(rows, row => intervals.push(row))
    expect(intervals).toEqual([expect.objectContaining({ start_id: 'start', end_id: 'end' })])
    const emitted: unknown[] = []
    expect(() => rebuildBundleCompanions([...rows].reverse(), row => emitted.push(row))).toThrow('not in event order')
    expect(emitted).toEqual([])
  })
})
