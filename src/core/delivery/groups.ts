// The question groups: how the rows that are `ask` are put to the operator
// (Spec 077 FR-025, FR-026, plan D15).
//
// Every row whose delivery state is `ask` belongs to exactly one group, and an
// answer to a group acts on whole operations (FR-008): all `ask` rows that share
// `operationKey` go into the same group, and a split never divides one. The key
// of an operation is the first of these that holds, looking at its `ask` rows in
// the order they were given:
//
//   ai:<session>      a row of an AI tool with a session
//   host:<net>        a row with a determined target; <net> is `hostGroupOf`
//   cmd:<program>     a command, narrowed to its module or file where possible
//   file:<agentType>  the first row is evidence (screenshot, marker, loot)
//   kind:<action>     anything else, by the first row's activity action
//
// The kind of a row is read through `activityClassification`, never by
// comparing `agentType` or `subtype` here.
//
// ── Three of D15's keys are not computed, because nothing can produce them ──
//
// - `rule:<id>`: there are no rules yet (T033, T037).
// - `remote:<name>`: no producer writes `_ingest.producer = remote:*` today.
// - `conflict:<name>|<address>`: name/address pairs arrive in T060.
//
// ── Not in this module ─────────────────────────────────────────────────────
//
// Nothing here is a screen, an IPC route or a write of marks. Nothing calls it
// yet: its caller is the answering section of the export dialog (T032).
//
// Pure: no database, no clock, no module state. The snapshot supplies command
// context even when only a command's output was selected.

import { activityClassification, operationKey } from '../activity-projection'
import { compareCodeUnits } from '../code-unit-order'
import { hostGroupOf } from '../scope-evaluator'
import { commandUse } from './command-purpose'
import { deliveryContext, type DeliverableRow, type DeliveryRequest } from './deliver'
import { deliveryOf } from './state'
import { determinedTarget } from './target'

export interface QuestionGroup {
  /** `ai:<session>`, `host:<net>`, `cmd:<program>`, `file:<agentType>`,
   *  `kind:<action>`; after a split, `<key>@<session>`. */
  key: string
  /** The ids of the `ask` rows in this group, in the order they were given. */
  ids: string[]
  /** How many terminals or AI sessions the group's operations come from. */
  sessions: number
  /** A hint only: the determined target of the latest row of the group's one
   *  session, or null. */
  hint: string | null
  conflict?: { ruleLabel: string; scopeEntries: string[] }
}

/** One operation's `ask` rows and what its group is decided by. */
interface Operation {
  key: string
  session: string | null
  ids: string[]
}

/** A group before its hint is known. `hintSession` is the one session every
 *  operation of the group comes from, or null. */
interface Draft {
  key: string
  ids: string[]
  sessions: number
  hintSession: string | null
}

function bySizeThenKey(a: { key: string; ids: string[] }, b: { key: string; ids: string[] }): number {
  return b.ids.length - a.ids.length || compareCodeUnits(a.key, b.key)
}

export function questionGroups<R extends DeliverableRow>(
  request: DeliveryRequest<R>,
  options?: { split?: ReadonlySet<string> }
): QuestionGroup[] {
  const context = deliveryContext(request)

  // The `ask` rows, by operation, in the order the operations first appear.
  // `position` is where each row stood among them: a group's `ids` are put
  // back in that order, because two operations of one group can interleave.
  const rowsByOperation = new Map<string, R[]>()
  const position = new Map<string, number>()
  const targetConflicts = new Map<string, string>()
  const conflicts = new Map<string, Extract<ReturnType<typeof deliveryOf>, { reason: 'rule-scope-conflict' }>>()
  for (const row of request.rows) {
    const decision = deliveryOf(row, context)
    if (decision.state !== 'ask') continue
    if (decision.reason === 'rule-scope-conflict') conflicts.set(row.id, decision)
    if (decision.reason === 'target-conflict') targetConflicts.set(row.id, `conflict:${decision.name}|${decision.address}`)
    position.set(row.id, position.size)
    const key = operationKey(row)
    const rows = rowsByOperation.get(key)
    if (rows) rows.push(row)
    else rowsByOperation.set(key, [row])
  }

  const commands = new Map<string, NonNullable<ReturnType<typeof commandUse>>>()
  for (const row of request.snapshot) {
    if (typeof row.data.command !== 'string') continue
    const key = operationKey(row)
    if (!rowsByOperation.has(key)) continue
    const use = commandUse(row.data.command, row.data.cwd)
    if (!use) continue
    const current = commands.get(key)
    if (!current) commands.set(key, use)
    else if (current.purpose !== use.purpose) commands.set(key, { program: current.program })
  }

  const operations: Operation[] = []
  for (const [operation, rows] of rowsByOperation) {
    let ai: string | null = null
    let host: string | null = null
    let session: string | null = null
    for (const row of rows) {
      const c = activityClassification(row)
      if (session === null) session = c.sourceSession
      if (ai === null && c.provider !== null && c.sourceSession !== null) ai = c.sourceSession
      if (host === null) {
        const target = determinedTarget(row, context.sourceOf)
        if (target !== null) host = hostGroupOf(target.target)
      }
    }
    const first = activityClassification(rows[0])
    const use = commands.get(operation)
    const cmd = use?.purpose ?? use?.program
    const conflict = rows.map(row => conflicts.get(row.id)).find(value => value !== undefined)
    const targetConflict = rows.map(row => targetConflicts.get(row.id)).find(value => value !== undefined)
    const key = conflict ? `rule:${conflict.ruleId}`
      : ai !== null ? `ai:${ai}`
      : targetConflict ?? (host !== null ? `host:${host}`
        : cmd !== undefined ? `cmd:${cmd}`
          : first.action === 'evidence' ? `file:${rows[0].agentType}`
            : `kind:${first.action}`)
    operations.push({ key, session, ids: rows.map((r) => r.id) })
  }

  const byKey = new Map<string, Operation[]>()
  for (const op of operations) {
    const list = byKey.get(op.key)
    if (list) list.push(op)
    else byKey.set(op.key, [op])
  }

  const draftOf = (key: string, ops: Operation[]): Draft => {
    const sessions = new Set<string>()
    let anyNull = false
    for (const op of ops) {
      if (op.session === null) anyNull = true
      else sessions.add(op.session)
    }
    const only = !anyNull && sessions.size === 1 ? [...sessions][0] : null
    const ids = ops.flatMap((op) => op.ids).sort((a, b) => (position.get(a) as number) - (position.get(b) as number))
    return { key, ids, sessions: sessions.size, hintSession: only }
  }

  const ordered = [...byKey].map(([key, ops]) => draftOf(key, ops)).sort(bySizeThenKey)

  const split = options?.split
  const drafts: Draft[] = []
  for (const group of ordered) {
    if (!split?.has(group.key)) { drafts.push(group); continue }
    const ops = byKey.get(group.key) as Operation[]
    const bySession = new Map<string, Operation[]>()
    const loose: Operation[] = []
    for (const op of ops) {
      if (op.session === null) { loose.push(op); continue }
      const list = bySession.get(op.session)
      if (list) list.push(op)
      else bySession.set(op.session, [op])
    }
    drafts.push(...[...bySession].map(([session, list]) => draftOf(`${group.key}@${session}`, list)).sort(bySizeThenKey))
    if (loose.length > 0) drafts.push(draftOf(group.key, loose))
  }

  // One walk of the snapshot, for the sessions some group needs a hint for.
  const needed = new Set<string>()
  for (const d of drafts) if (d.hintSession !== null) needed.add(d.hintSession)
  const latest = new Map<string, { timestamp: number; id: string; target: string }>()
  if (needed.size > 0) {
    for (const row of request.snapshot) {
      const session = activityClassification(row).sourceSession
      if (session === null || !needed.has(session)) continue
      const target = determinedTarget(row, context.sourceOf)
      if (target === null) continue
      const best = latest.get(session)
      if (best === undefined || row.timestamp > best.timestamp
        || (row.timestamp === best.timestamp && compareCodeUnits(row.id, best.id) > 0)) {
        latest.set(session, { timestamp: row.timestamp, id: row.id, target: target.target })
      }
    }
  }

  return drafts.map(d => {
    const group: QuestionGroup = { key: d.key, ids: d.ids, sessions: d.sessions,
      hint: d.hintSession === null ? null : latest.get(d.hintSession)?.target ?? null }
    const reasons = d.ids.flatMap(id => conflicts.get(id) ?? [])
    if (reasons.length > 0) {
      group.conflict = { ruleLabel: reasons[0].ruleLabel, scopeEntries: [...new Set(reasons.map(reason => reason.scopeEntry))].sort(compareCodeUnits) }
    }
    return group
  })
}
