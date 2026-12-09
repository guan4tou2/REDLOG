import path from 'node:path'
import { activityClassification } from '../activity-projection'
import { commandUse } from './command-purpose'
import { matchPattern, type ScopePolicy } from '../scope-evaluator'
import { firstSimpleCommand } from '../target-extractor'
import { programName } from '../terminal-class'
import { indexRows, isMarkerOrSystem } from './selectors'
import type { DeliveryRow } from './state'
import { classifyTarget, determinedTarget, type TargetRelation } from './target'

export interface DeliveryRule {
  id: string
  action: 'withhold' | 'deliver'
  match: { kind: 'host' | 'path'; pattern: string; mode?: never }
    | { kind: 'command'; pattern: string; mode?: 'purpose' }
  since: number
  salt?: string
}

export type DeliveryRuleScope = 'project' | 'machine'

export interface DeliveryRules {
  project: readonly DeliveryRule[]
  machine: readonly DeliveryRule[]
}

export type RuleDecision =
  | { state: 'withhold'; reason: 'operator-excluded' }
  | { state: 'deliver'; reason: 'rule' }
  | { state: 'ask'; reason: 'rule-scope-conflict'; ruleId: string; ruleLabel: string; scopeEntry: string }

const WINDOWS_ABSOLUTE_PATH = /^[A-Za-z]:[\\/]|^\\\\/

/** A normalized segment prefix. Never resolve symlinks or consult the current
 * working directory, including when replaying a Windows project on Unix. */
function inDirectory(value: string, prefix: string): boolean {
  const windows = WINDOWS_ABSOLUTE_PATH.test(prefix)
  const windowsValue = WINDOWS_ABSOLUTE_PATH.test(value)
  if (windows !== windowsValue) return false
  const style = windows ? path.win32 : path.posix
  if (!style.isAbsolute(value) || !style.isAbsolute(prefix)) return false
  const relative = style.relative(style.normalize(prefix), style.normalize(value))
  return relative === '' || (!style.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + style.sep))
}

function isRemote(row: DeliveryRow): boolean {
  const stamp = row.data._ingest as { producer?: unknown } | undefined
  return typeof stamp?.producer === 'string' && stamp.producer.startsWith('remote:')
}

/** The activity menu can author a path rule only for local shell commands
 * whose recorded working directories refer to the same absolute path. */
export function shellRuleDirectory(rows: readonly DeliveryRow[]): string | null {
  const first = rows[0]?.data.cwd
  if (typeof first !== 'string') return null
  for (const row of rows) {
    const activity = activityClassification(row)
    const cwd = row.data.cwd
    if (activity.action !== 'command' || activity.provider !== null || isRemote(row) || typeof cwd !== 'string'
      || !inDirectory(cwd, first) || !inDirectory(first, cwd)) return null
  }
  const style = WINDOWS_ABSOLUTE_PATH.test(first) ? path.win32 : path.posix
  const normalized = style.normalize(first)
  const root = style.parse(normalized).root
  return normalized.length > root.length && normalized.endsWith(style.sep) ? normalized.slice(0, -1) : normalized
}

function matchesCommand(command: string, pattern: string): boolean {
  if (/[*?\[]/.test(pattern)) {
    // Treat the entire command as a single component. Slashes inside
    // arguments must not stop a wildcard from matching.
    const component = (value: string) => value.replaceAll('/', '\u0000')
    return path.posix.matchesGlob(component(command), component(pattern))
  }
  if (pattern.includes(' ')) return pattern === command
  const segment = firstSimpleCommand(command)
  return segment !== null && programName(segment.trim().split(/\s+/)) === pattern
}

export function matchesDeliveryRule(row: DeliveryRow, rule: DeliveryRule): boolean {
  if (row.createdAt === undefined || row.createdAt < rule.since || isMarkerOrSystem(row)) return false
  const { kind, pattern } = rule.match
  if (kind === 'host') {
    const target = determinedTarget(row)
    return target !== null && matchPattern(target.target, pattern)
  }
  const activity = activityClassification(row)
  const isShell = activity.action === 'command' && activity.provider === null
  if (kind === 'command') {
    if (!isShell || typeof row.data.command !== 'string') return false
    return rule.match.mode === 'purpose'
      ? commandUse(row.data.command, row.data.cwd)?.purpose === pattern
      : matchesCommand(row.data.command, pattern)
  }
  if (isRemote(row)) return false
  if (!isShell && activity.provider === null) return false
  return typeof row.data.cwd === 'string' && inDirectory(row.data.cwd, pattern)
}

/** One policy evaluation per snapshot. Exclusion and conflicts cover an
 * operation. A project allow rule only delivers rows that match explicitly. */
export function resolveRules(rules: DeliveryRules, scope: ScopePolicy, rows: readonly DeliveryRow[], targetOf: (row: DeliveryRow) => TargetRelation = row => classifyTarget(row, scope)): (id: string) => RuleDecision | undefined {
  const states = new Map<string, RuleDecision>()
  if (rules.project.length === 0 && rules.machine.length === 0) return () => undefined
  const projectDenies = rules.project.filter(rule => rule.action === 'withhold')
  const projectAllows = rules.project.filter(rule => rule.action === 'deliver')

  for (const operation of indexRows(rows).byOperation.values()) {
    if (operation.some(row => projectDenies.some(rule => matchesDeliveryRule(row, rule)))) {
      for (const row of operation) states.set(row.id, { state: 'withhold', reason: 'operator-excluded' })
      continue
    }
    const machine = rules.machine.find(rule => operation.some(row => matchesDeliveryRule(row, rule)))
    if (!machine) {
      for (const row of operation) {
        if (projectAllows.some(rule => matchesDeliveryRule(row, rule))) states.set(row.id, { state: 'deliver', reason: 'rule' })
      }
      continue
    }
    const projectAllow = projectAllows.find(rule => operation.some(row => matchesDeliveryRule(row, rule)))
    const inScope = operation.map(targetOf).find(relation => relation.relation === 'in-scope')
    const scopeEntry = projectAllow?.id ?? inScope?.matchedBy
    const decision: RuleDecision = scopeEntry === undefined
      ? { state: 'withhold', reason: 'operator-excluded' }
      : { state: 'ask', reason: 'rule-scope-conflict', ruleId: machine.id, ruleLabel: machine.match.pattern, scopeEntry }
    for (const row of operation) states.set(row.id, decision)
  }
  return id => states.get(id)
}
