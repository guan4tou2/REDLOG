import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { invalidateChainHeadCache, resetEventCountCache } from '../db/events'
import { getDB, getProjectDir } from '../db/index'
import { takeExportSnapshot } from '../export-plan'
import { iterateSnapshotEvents } from '../export-selection'
import { ingestEvent } from '../ingest'
import { writeAnswerMarks } from './marks'
import { readDeliveryPolicy, saveDeliveryRules } from './rule-store'
import { matchesDeliveryRule, type DeliveryRule, type DeliveryRuleScope } from './rules'

type Operator = { engagementId: string; operatorId: string }
type RuleMatch = DeliveryRule['match']
type RuleAudit = {
  subtype: 'delivery_rule'
  op: 'add' | 'remove'
  rule_id: string
  scope: DeliveryRuleScope
  match_kind: RuleMatch['kind']
  match_mode?: 'purpose'
  action: DeliveryRule['action']
  since: number
  pattern?: string
  pattern_salted_sha256?: string
}

function auditOf(rule: DeliveryRule, scope: DeliveryRuleScope): RuleAudit {
  const audit: RuleAudit = {
    subtype: 'delivery_rule', op: 'add', rule_id: rule.id, scope,
    match_kind: rule.match.kind, action: rule.action, since: rule.since,
    ...(rule.match.mode && { match_mode: rule.match.mode })
  }
  if (rule.action === 'deliver') return { ...audit, pattern: rule.match.pattern }
  // Internally created salts are 32-byte random values, stored as hex. A
  // pre-existing local rule may carry a non-hex salt as literal text.
  const salt = rule.salt ?? ''
  return { ...audit, pattern_salted_sha256: createHash('sha256')
    .update(/^[a-f0-9]{64}$/i.test(salt) ? Buffer.from(salt, 'hex') : Buffer.from(salt))
    .update(rule.match.pattern, 'utf8').digest('hex') }
}

function sameRule(audit: RuleAudit, current: RuleAudit | undefined): boolean {
  return current !== undefined && audit.match_kind === current.match_kind && audit.action === current.action
    && audit.match_mode === current.match_mode && audit.since === current.since && audit.pattern === current.pattern
    && audit.pattern_salted_sha256 === current.pattern_salted_sha256
}

function writeAudit(audit: RuleAudit, who: Operator): void {
  const written = ingestEvent('system', {
    subtype: 'delivery_rule', op: audit.op, rule_id: audit.rule_id, scope: audit.scope,
    match_kind: audit.match_kind, action: audit.action, since: audit.since,
    match_mode: audit.match_mode, pattern: audit.pattern, pattern_salted_sha256: audit.pattern_salted_sha256
  }, who)
  if (!written) throw new Error('delivery rule audit refused')
}

function transaction<T>(write: () => T): T {
  try { return getDB().transaction(write).immediate() }
  catch (error) {
    invalidateChainHeadCache()
    resetEventCountCache()
    throw error
  }
}

function writeMarks(ids: readonly string[], action: 'withhold' | 'deliver', who: Operator, backfill = false): number {
  if (ids.length === 0) return 0
  const written = writeAnswerMarks(ids, action, who, backfill ? 'operator-excluded' : 'answer')
  if (written === null) throw new Error('delivery rule annotations refused')
  return written
}

/** D31. The audit entry and all marks land together. A failed private-file
 * write leaves the marks retractable; opening the project reconciles the audit. */
export function addDeliveryRule(match: RuleMatch, action: DeliveryRule['action'], scope: DeliveryRuleScope,
  selectedIds: readonly string[], who: Operator, reason: 'answer' | 'operator-excluded' = 'answer'): { marks: number } {
  if (scope === 'machine' && action !== 'withhold') throw new Error('invalid delivery rule scope')
  const dir = getProjectDir()
  const { rules: policy } = readDeliveryPolicy(dir)
  const rule: DeliveryRule = {
    id: randomUUID(), action, since: Date.now(), match,
    ...(action === 'withhold' && { salt: randomBytes(32).toString('hex') })
  }
  const audit = auditOf(rule, scope)
  const marks = transaction(() => {
    const affected = new Set(reason === 'operator-excluded' ? selectedIds : [])
    const answered = new Set(reason === 'answer' ? selectedIds : [])
    if (action === 'withhold') {
      // Use the same matching semantics, applying the time cut in reverse to
      // identify the old rows. Mark resolution supplies operation inheritance.
      const backfill = { ...rule, since: 0 }
      for (const row of iterateSnapshotEvents(takeExportSnapshot())) {
        if (!answered.has(row.id) && row.createdAt < rule.since && matchesDeliveryRule(row, backfill)) affected.add(row.id)
      }
    }
    writeAudit(audit, who)
    return writeMarks([...affected], 'withhold', who, true) + writeMarks([...answered], action, who)
  })
  saveDeliveryRules(dir, scope, [...policy[scope], rule])
  return { marks }
}

/** Public only to the local settings panel. Keep salts in the policy files. */
export function deliveryRuleList(): Array<Pick<DeliveryRule, 'id' | 'action' | 'match'> & { scope: DeliveryRuleScope }> {
  const { rules: policy } = readDeliveryPolicy(getProjectDir())
  return (['project', 'machine'] as const).flatMap(scope => policy[scope].map(({ id, action, match }) => ({ id, action, match, scope })))
}

export function removeDeliveryRule(id: string, scope: DeliveryRuleScope, who: Operator): boolean {
  const dir = getProjectDir()
  const { rules: policy } = readDeliveryPolicy(dir)
  const rule = policy[scope].find(candidate => candidate.id === id)
  if (!rule) return false
  transaction(() => writeAudit({ ...auditOf(rule, scope), op: 'remove' }, who))
  saveDeliveryRules(dir, scope, policy[scope].filter(candidate => candidate.id !== id))
  return true
}

/** Resolve both interrupted local mutations and machine policy changes made
 * with this project closed. Replaying an unchanged policy adds no rows. */
export function reconcileDeliveryRules(who: Operator): void {
  const { rules: policy } = readDeliveryPolicy(getProjectDir())
  const active = new Map<string, RuleAudit>()
  for (const scope of ['project', 'machine'] as const) {
    for (const rule of policy[scope]) active.set(scope + ':' + rule.id, auditOf(rule, scope))
  }
  const written = new Map<string, RuleAudit>()
  const rows = getDB().prepare('SELECT data FROM events WHERE agent_type = ? AND subtype = ? ORDER BY rowid')
    .all('system', 'delivery_rule') as Array<{ data: string }>
  for (const { data } of rows) {
    const { op, rule_id, scope, match_kind, match_mode, action, since, pattern, pattern_salted_sha256 } = JSON.parse(data) as RuleAudit
    const key = scope + ':' + rule_id
    if (op === 'remove') written.delete(key)
    else written.set(key, { subtype: 'delivery_rule', op, rule_id, scope, match_kind, match_mode, action, since,
      ...(action === 'withhold' ? { pattern_salted_sha256 } : { pattern }) })
  }
  const changes: RuleAudit[] = []
  for (const [key, audit] of written) {
    const current = active.get(key)
    if (!sameRule(audit, current)) changes.push({ ...audit, op: 'remove' })
  }
  for (const [key, audit] of active) {
    if (!sameRule(audit, written.get(key))) changes.push(audit)
  }
  if (changes.length > 0) transaction(() => { for (const audit of changes) writeAudit(audit, who) })
}
