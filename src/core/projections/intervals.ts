import type { Database } from 'better-sqlite3'
import { rowTerminal } from '../ingest/terminal'
import { fieldText } from '../ingest/field-text'
import { INTERVALS, STATES } from '../kinds/intervals'
import { kindTagOf } from '../kinds/tag'
import type { IntervalDef, KindTag } from '../kinds/types'
import type { RedLogEvent } from '../db/event-types'

type Input = Pick<RedLogEvent, 'id' | 'timestamp' | 'engagementId' | 'sessionId' | 'agentType' | 'data'>
type EndBasis = 'observed' | 'superseded' | 'data-range' | 'open'
export interface IntervalSpan {
  interval: string
  key: string
  start_id: string | null
  start_ts: number | null
  end_id: string | null
  end_ts: number | null
  end_basis: EndBasis
  value: unknown
}

const schema = `
  CREATE TABLE IF NOT EXISTS intervals (
    interval TEXT NOT NULL, key TEXT NOT NULL,
    record_scope TEXT NOT NULL, pair_key TEXT, group_key TEXT,
    start_id TEXT, start_ts INTEGER, end_id TEXT, end_ts INTEGER,
    end_basis TEXT NOT NULL, value TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS interval_open_pair ON intervals(interval, record_scope, pair_key)
    WHERE end_basis = 'open';
  CREATE INDEX IF NOT EXISTS interval_open_group ON intervals(interval, record_scope, group_key)
    WHERE end_basis = 'open';
  CREATE INDEX IF NOT EXISTS interval_open_start ON intervals(interval, record_scope, start_id)
    WHERE end_basis = 'open';
  CREATE INDEX IF NOT EXISTS interval_output_order ON intervals(start_ts, interval, key);
`

type StoredSpan = Omit<IntervalSpan, 'value'> & { value: string }
type Change = { def: IntervalDef; edge: 'start' | 'end' | 'supersede' | 'supersede-group' }

function indexChanges(definitions: readonly IntervalDef[]): Map<KindTag, Change[]> {
  const map = new Map<KindTag, Change[]>()
  for (const def of definitions) {
    // A new project opening closes the earlier one before starting its own.
    const edges = [
      [def.groupSupersededBy ?? [], 'supersede-group'],
      [def.supersededBy ?? [], 'supersede'],
      [def.end, 'end'],
      [def.start, 'start']
    ] as const
    for (const [kinds, edge] of edges) {
      for (const kind of kinds) {
        const entry = { def, edge }
        const changes = map.get(kind)
        if (changes) changes.push(entry)
        else map.set(kind, [entry])
      }
    }
  }
  return map
}

function tuple(...parts: Array<string | null>): string {
  return JSON.stringify(parts)
}

function stateValue(value: unknown): string {
  return JSON.stringify(value ?? null)
}

function identityText(value: unknown): string | null {
  return fieldText(value) || null
}

function agentSession(data: Input['data']): string | null {
  const provider = identityText(data.agent)
  const session = identityText(data.session_id)
  return provider && session ? tuple(provider, session) : null
}

function pairKey(key: IntervalDef['key'], data: Input['data'], terminal: string | null): string | null {
  switch (key) {
    case 'global': return 'global'
    case 'terminal': return terminal
    case 'command-id': {
      const commandId = data.command_id
      return typeof commandId === 'string' && commandId !== '' ? tuple(terminal, commandId) : null
    }
    case 'terminal-pid-command': {
      const command = identityText(data.command)
      return command ? tuple(terminal, identityText(data.pid), command) : null
    }
    case 'agent-session': return agentSession(data)
    case 'tool-pair': {
      const session = agentSession(data)
      const id = identityText(data.tool_use_id)
      return session && id ? tuple(session, id) : null
    }
    case 'flow-id': return identityText(data.flow_id)
    case 'pid': return identityText(data.pid)
    case 'pivot-route': return identityText(data.command)
    case 'c2-route': {
      const via = identityText(data.via) ?? identityText(data.host)
      const session = identityText(data.session)
      return via || session ? tuple(identityText(data.framework), session, via, identityText(data.route)) : null
    }
    case 'socket': {
      const parts = [data.proto, data.local_port, data.remote_addr, data.remote_port].map(identityText)
      return parts.every(Boolean) ? tuple(...parts) : null
    }
    case 'data-range': return null
    case 'source': return identityText(data.source)
  }
}

/** A source's own state, like the project's, outlives an app session. */
function recordScope(event: Input, key: IntervalDef['key']): string {
  return key === 'global' || key === 'source' ? tuple(event.engagementId) : tuple(event.engagementId, event.sessionId)
}

function groupKey(def: IntervalDef, event: Input, terminal: string | null): string | null {
  if (def.key === 'global') return 'global'
  if (def.key === 'tool-pair') return agentSession(event.data)
  if (def.key === 'source') return identityText(event.data.source)
  return terminal
}

function captureRange(data: Input['data']): [number, number] | null {
  const { gap_started_at: start, gap_ended_at: end } = data
  return typeof start === 'number' && Number.isFinite(start) && typeof end === 'number' && Number.isFinite(end) && end >= start
    ? [start, end] : null
}

function createSchema(db: Database): void {
  db.exec(schema)
}

/** The same fold takes a whole snapshot or the next ordered slice. Every
 * lookup is against its own projection, including when the caller gave only
 * delivered rows and uses an empty in-memory database. */
function apply(db: Database, rows: Iterable<Input>, definitions = INTERVALS, states = STATES): void {
  const changes = indexChanges(definitions)
  const stateByKind = new Map(states.flatMap(state => state.transitions.map(kind => [kind, state] as const)))
  const insert = db.prepare(`
    INSERT INTO intervals (interval, key, record_scope, pair_key, group_key,
      start_id, start_ts, end_id, end_ts, end_basis, value)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const closePair = db.prepare(`
    UPDATE intervals SET end_id = ?, end_ts = ?, end_basis = ?
    WHERE rowid = (SELECT rowid FROM intervals WHERE interval = ? AND record_scope = ?
      AND pair_key = ? AND end_basis = 'open' ORDER BY rowid DESC LIMIT 1)
  `)
  const closeStart = db.prepare(`
    UPDATE intervals SET end_id = ?, end_ts = ?, end_basis = ?
    WHERE interval = ? AND record_scope = ? AND start_id = ? AND end_basis = 'open'
  `)
  const closeGroup = db.prepare(`
    UPDATE intervals SET end_id = ?, end_ts = ?, end_basis = 'superseded', value = COALESCE(?, value)
    WHERE interval = ? AND record_scope = ? AND group_key = ? AND end_basis = 'open'
  `)

  db.transaction(() => {
    for (const event of rows) {
      if (!Number.isFinite(event.timestamp)) continue
      const { id, timestamp: time, data } = event
      const kind = kindTagOf(event.agentType, data)
      const intervalChanges = changes.get(kind)
      const state = stateByKind.get(kind)
      if (!intervalChanges && !state) continue
      const terminal = rowTerminal(data)
      const key = terminal === null ? 'global' : `terminal:${terminal}`

      if (state && (state.groupBy === 'global' || terminal !== null)) {
        const grouping = state.groupBy === 'global' ? 'global' : key
        const scope = recordScope(event, state.groupBy)
        const value = data[state.valueFieldByKind?.[kind] ?? state.valueField] ?? null
        closeGroup.run(id, time, null, state.id, scope, grouping)
        insert.run(state.id, grouping, scope, null, grouping, id, time, null, null, 'open', stateValue(value))
      }

      for (const { def, edge } of intervalChanges ?? []) {
        const scope = recordScope(event, def.key)
        const ownKey = def.key === 'global' ? 'global'
          : def.key === 'source' ? `source:${identityText(data.source) ?? ''}` : key
        const filter = edge === 'start' ? def.startWhen : edge === 'end' ? def.endWhen : undefined
        if (filter && data[filter.field] !== filter.equals) continue
        if (def.key === 'data-range') {
          const range = captureRange(data)
          if (range) insert.run(def.id, ownKey, scope, null, null, id, range[0], id, range[1], 'data-range', 'null')
          continue
        }
        const group = groupKey(def, event, terminal)
        if (edge === 'supersede-group') {
          const value = def.open === 'unknown-before' ? '"unknown"' : null
          closeGroup.run(id, time, value, def.id, scope, group)
          continue
        }
        const pair = pairKey(def.key, data, terminal) ?? (def.fallbackKey && pairKey(def.fallbackKey, data, terminal)) ?? null
        if (edge === 'start') {
          const value = def.valueField ? stateValue(data[def.valueField]) : 'null'
          insert.run(def.id, ownKey, scope, pair, group, id, time, null, null, 'open', value)
          continue
        }
        const basis = edge === 'end' ? 'observed' : 'superseded'
        // Tool links identify transcript parents. The tool-use id pairs its result.
        const usesLifecycleLinks = def.key === 'command-id' || def.key === 'flow-id'
        const causes = usesLifecycleLinks && Array.isArray(data._causes)
          ? data._causes.filter((cause): cause is string => typeof cause === 'string' && cause.length > 0)
          : []
        // An explicit lifecycle link may point outside this snapshot. Keep that
        // endpoint unknown instead of attaching it to another occurrence.
        const closed = causes.length
          ? causes.some(cause => closeStart.run(id, time, basis, def.id, scope, cause).changes > 0)
          : closePair.run(id, time, basis, def.id, scope, pair).changes > 0
        if (!closed && (edge === 'end' || causes.length > 0 || pair)) {
          insert.run(def.id, ownKey, scope, pair, group, null, null, id, time, basis, 'null')
        }
      }
    }
  })()
}

function* read(db: Database): Generator<IntervalSpan> {
  const query = db.prepare<[], StoredSpan>(`
    SELECT interval, key, start_id, start_ts, end_id, end_ts, end_basis, value
    FROM intervals ORDER BY start_ts, interval, key, rowid
  `)
  for (const row of query.iterate()) yield { ...row, value: JSON.parse(row.value) as unknown }
}

export const intervalProjection = { version: 1, createSchema, apply, read }
