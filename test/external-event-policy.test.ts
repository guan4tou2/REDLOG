import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, it, expect } from 'vitest'
import { appendRefusal, isExternalEventAllowed, isKindAllowed } from '../src/core/external-event-policy'

describe('external event policy', () => {
  it('still accepts ordinary external types', () => {
    expect(isExternalEventAllowed('scanner', {})).toBe(true)
    expect(isExternalEventAllowed('pcap', { subtype: 'x' })).toBe(true)
  })

  it('accepts exactly the producer heartbeat under system (what pcap-capture posts)', () => {
    expect(isExternalEventAllowed('system', { subtype: 'producer_heartbeat', producer: 'pcap-capture' })).toBe(true)
  })

  // Spec 071 FR-090: the receiver-owned keys leave `data` before policy reads
  // it, so a heartbeat whose producer also sends `_ingest` (or `_raw`, …) is
  // still exactly a heartbeat. The keys themselves are taken out, and named in
  // the stamp's `stripped`, by ingest().
  it('judges the heartbeat without the receiver-owned keys (FR-090)', () => {
    for (const k of ['_ingest', '_raw', '_clock_anomaly', '_source_time_rejected']) {
      expect(isExternalEventAllowed('system', { subtype: 'producer_heartbeat', producer: 'pcap-capture', [k]: { door: 'forged' } }), k).toBe(true)
      expect(isKindAllowed('legacy', 'system', { subtype: 'producer_heartbeat', producer: 'pcap-capture', [k]: 1 }), k).toBe(true)
    }
    // Not a way round the two-key rule: anything else still counts.
    expect(isExternalEventAllowed('system', { subtype: 'producer_heartbeat', producer: 'pcap-capture', _ingest: {}, _causes: [] })).toBe(false)
  })

  it('refuses every other external system event', () => {
    for (const data of [
      {},
      undefined,
      null,
      'str',
      [],
      { subtype: 'api_started' },
      { subtype: 'session_start' },
      { subtype: 'chain_anchor', producer: 'pcap-capture' },
      { subtype: 'producer_heartbeat' },
      { subtype: 'producer_heartbeat', producer: '' },
      { subtype: 'producer_heartbeat', producer: 7 },
      { subtype: 'producer_heartbeat', producer: "x' OR 1=1" },
      { subtype: 'producer_heartbeat', producer: 'pcap-capture', extra: 'forged' },
      { subtype: 'producer_heartbeat', producer: 'pcap-capture', operator_id: 'x' }
    ]) {
      expect(isExternalEventAllowed('system', data), JSON.stringify(data)).toBe(false)
    }
  })

  // Spec 073 FR-039: delivery never withholds or masks a well-formed
  // signing-key change, so no outside writer may post one. The API (`legacy`,
  // the operator's token, a source credential) and the spool drain
  // (`legacy-handoff`, spool-drain.ts) all refuse it.
  it('refuses a signing-key change from every outside writer, the spool drain included', () => {
    const change = { subtype: 'signing_key_added', publicKey: 'AAAA', previousPublicKey: 'BBBB', fingerprint: 'a'.repeat(64), reason: 'restore-other-computer', endorsement: null }
    for (const data of [change, { ...change, _ingest: { v: 1 } }]) {
      expect(isExternalEventAllowed('system', data)).toBe(false)
      expect(isKindAllowed('legacy', 'system', data)).toBe(false)
      expect(isKindAllowed('legacy-handoff', 'system', data)).toBe(false)
      expect(appendRefusal({ class: 'operator' }, 'system', data)).toBe('type')
      expect(appendRefusal({ class: 'plugin', producer: 'p', kinds: ['system:signing_key_added'] }, 'system', data)).toBe('type')
    }
    const drain = fs.readFileSync(path.join(__dirname, '../src/core/spool-drain.ts'), 'utf8')
    expect(drain).toContain(`isKindAllowed('legacy-handoff', agentType, spooled)`)
  })

  it('does not open other derived types', () => {
    for (const t of ['pivot', 'cleanup', 'loot', 'scope_violation', 'nonsense']) {
      expect(isExternalEventAllowed(t, { subtype: 'producer_heartbeat', producer: 'pcap-capture' })).toBe(false)
    }
  })
})

// Spec 071 T010: the kind policy has a `legacy` row, but POST /api/events does
// not ask it — the route keeps its own two checks, because it answers them with
// two different 403s. This holds the two to one policy: both checks are lifted
// out of src/core/api-server.ts with the TypeScript parser and run beside
// `isKindAllowed('legacy', …)` over the same pairs. When the route asks the
// table itself, this test goes.
describe('the `legacy` row is the policy POST /api/events applies', () => {
  const file = path.join(__dirname, '..', 'src', 'core', 'api-server.ts')
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
  const conditions: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isIfStatement(node) && /\bjson\(res, 403\b|\brefuseKind\(/.test(node.thenStatement.getText(sf))) conditions.push(node.expression.getText(sf))
    ts.forEachChild(node, visit)
  }
  visit(sf)
  // Each check as the route writes it, outside the E2E seed door.
  const lift = (needle: string, params: string): ((agentType: string, data: unknown) => boolean) => {
    const found = conditions.filter((c) => c.includes(needle))
    expect(found, `api-server.ts: one 403 check naming ${needle}`).toHaveLength(1)
    const js = ts.transpileModule(`return (${found[0]})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    return new Function('e2eSeed', 'isExternalEventAllowed', ...params.split(','), js).bind(null, false, isExternalEventAllowed) as (agentType: string, data: unknown) => boolean
  }

  it('accepts and refuses the same (agent_type, data) pairs as the route', () => {
    const refusedType = lift('isExternalEventAllowed(', 'agentType,body')
    // The second check is appendRefusal for the operator's token (Spec 071
    // T042); the route calls it outside the seed door.
    const source = fs.readFileSync(file, 'utf8')
    expect(source).toMatch(/if \(!e2eSeed\) \{\s*const why = appendRefusal\(writer, agentType, data\)\s*if \(why\) \{ refuseKind\(why\); return \}/)
    expect(source).toMatch(/principal\.kind === 'operator'\s*\? \{ class: 'operator' as const \}/)
    const refusedAmendment = (agentType: string, data: unknown): boolean =>
      appendRefusal({ class: 'operator' }, agentType, data as Record<string, unknown>) !== null
    // The route's admission, for a body whose data is an object (anything else
    // is a 400 before the second check, not a policy answer).
    const route = (agentType: string, data: unknown): boolean =>
      !refusedType(agentType, { data }) && !refusedAmendment(agentType, data ?? {})
    // EXTERNAL_ALLOWED_AGENT_TYPES, the derived types its comment names, the
    // route's default `external`, and one unknown type.
    const types = ['scanner', 'shell', 'terminal', 'dns', 'external', 'agent', 'marker', 'process', 'credential_use',
      'file_transfer', 'screenshot', 'browser', 'http_navigation', 'pcap',
      'system', 'pivot', 'cleanup', 'loot', 'scope_violation', 'nonsense']
    const datas: unknown[] = [undefined, null, {}, { subtype: 'note' }, { subtype: 'amended' }, { subtype: 'command_start' },
      { subtype: 'producer_heartbeat', producer: 'pcap-capture' },
      { subtype: 'producer_heartbeat', producer: 'pcap-capture', extra: 'forged' },
      { subtype: 'recording_resumed', source: 'operator' }]
    const disagree: string[] = []
    let accepted = 0
    for (const t of types) {
      for (const d of datas) {
        const table = isKindAllowed('legacy', t, d)
        if (table) accepted++
        if (table !== route(t, d)) disagree.push(`${t} ${JSON.stringify(d)}: table ${table}, route ${!table}`)
      }
    }
    expect(disagree).toEqual([])
    // Neither side is vacuous: both accept and refuse.
    expect(accepted).toBeGreaterThan(0)
    expect(accepted).toBeLessThan(types.length * datas.length)
    expect(isKindAllowed('legacy', 'marker', { subtype: 'amended' })).toBe(false)
    expect(isKindAllowed('legacy', 'system', { subtype: 'producer_heartbeat', producer: 'pcap-capture' })).toBe(true)
  })
})
