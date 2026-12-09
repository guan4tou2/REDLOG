import { exactKind, LANE_DEFS } from './registry'
import type { KindTag, LaneId, PluginKind, PluginKindDecl, ReaderId } from './types'

const readers: ReadonlySet<string> = new Set<ReaderId>([
  'text-output', 'terminal-recording', 'http-exchange', 'image', 'file', 'packet-flow',
  'ai-transcript', 'record-fact', 'note', 'fields'
])

const familyByBand = { commands: 'commands', traffic: 'traffic', artifacts: 'artifacts', signals: 'signals' } as const

export function validatePluginKind(pluginId: string, decl: PluginKindDecl):
  { ok: true; kind: PluginKind; ignored: string[] } | { ok: false; reason: 'unknown-reader' | 'malformed' } {
  if (!pluginId || !decl || typeof decl.kind !== 'string' || !/^[a-z0-9_-]+:[a-z0-9_.-]*$/i.test(decl.kind) ||
    typeof decl.label !== 'string' || !decl.label.trim()) {
    return { ok: false, reason: 'malformed' }
  }
  if (decl.reader !== undefined && !readers.has(decl.reader)) return { ok: false, reason: 'unknown-reader' }

  const id = decl.kind as KindTag
  const agentType = id.slice(0, id.indexOf(':'))
  const lane = Object.hasOwn(LANE_DEFS, agentType) ? agentType as LaneId : 'system'
  const { band, labelKey } = LANE_DEFS[lane]
  const ignored = Object.keys(decl).filter(key => key !== 'kind' && key !== 'label' && key !== 'reader').sort()
  const def = exactKind(id)
  if (def) return { ok: true, kind: { ...def, pluginId, label: decl.label }, ignored }
  const family = exactKind(`${agentType}:*`)?.family ?? familyByBand[band]
  return {
    ok: true, ignored,
    kind: {
      id, pluginId, label: decl.label, status: 'active', role: 'effect', shape: 'point', tier: 'logged',
      pause: 'gated', writers: ['plugin'], identity: { terminal: false, command: false, flow: false, agentSession: false },
      cause: 'none', scopeSignal: false, title: 'plugin-label', labelKey, lane, band, family,
      activity: { group: 'event', action: 'other' }, reader: decl.reader === undefined ? 'fields' : decl.reader as ReaderId,
      content: [], badges: [], transcript: null, counts: { work: true, total: true }, housekeeping: 'never',
      export: { attachment: null, summary: null, har: null }, invalidates: []
    }
  }
}
