import { INTERVALS, STATES } from './intervals'
import { KIND_REGISTRY_VERSION, kindOf, exactKind } from './registry'
import { kindTagOf } from './tag'
import type { KindDef, KindRow, KindTag, PluginKind } from './types'

type ExportedKind = {
  family: KindDef['family'] | null
  id: KindTag
  labelKey: string | null
  role: KindDef['role'] | null
  shape: KindDef['shape'] | null
  source: 'core' | 'unregistered' | `plugin:${string}`
  status: KindDef['status'] | null
}

/** Takes delivered full rows, never rows from a broader project snapshot.
 * Object fields are constructed in canonical order for deterministic bytes. */
export function kindsJsonFor(
  rows: Iterable<KindRow>,
  intervalVersion: number,
  plugins?: ReadonlyMap<KindTag, PluginKind>
): string {
  const entries = new Map<KindTag, ExportedKind>()
  for (const row of rows) {
    const id = kindTagOf(row.agentType, row.data)
    if (entries.has(id)) continue
    const kind = kindOf(row, plugins)
    const plugin = kind && 'pluginId' in kind && !exactKind(id) ? kind : undefined
    entries.set(id, {
      family: kind?.family ?? null,
      id,
      labelKey: kind?.labelKey ?? null,
      role: kind?.role ?? null,
      shape: kind?.shape ?? null,
      source: plugin ? `plugin:${plugin.pluginId}` : kind ? 'core' : 'unregistered',
      status: kind?.status ?? null
    })
  }
  const kinds = [...entries.keys()].sort().map(id => entries.get(id)!)
  const intervals = [...INTERVALS.map(def => ({
    end: def.end,
    id: def.id,
    key: def.key,
    ...(def.members ? { members: def.members } : {}),
    open: def.open,
    role: def.role,
    start: def.start,
    ...(def.supersededBy || def.groupSupersededBy
      ? { supersededBy: [...def.supersededBy ?? [], ...def.groupSupersededBy ?? []] } : {})
  })), ...STATES.map(def => ({
    end: [],
    id: def.id,
    key: def.groupBy,
    open: 'until-next-start',
    role: 'state',
    start: def.transitions,
    supersededBy: def.transitions
  }))]
  return JSON.stringify({ intervals, kinds, projections: { intervals: intervalVersion }, registryVersion: KIND_REGISTRY_VERSION }) + '\n'
}
