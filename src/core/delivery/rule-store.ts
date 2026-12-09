import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readProjectDeliverySettings, writeProjectDeliveryRules, type RedLogConfig } from '../config'
import { mkdirPrivate, writePrivateFileAtomic } from '../private-fs'
import { isCommandPurpose } from './command-purpose'
import type { DeliveryRule, DeliveryRules, DeliveryRuleScope } from './rules'

/** A present but invalid policy must not silently disable an exclusion. */
function parseRules(value: unknown, machine: boolean): DeliveryRule[] {
  if (!Array.isArray(value)) throw new Error('invalid delivery rules')
  const seen = new Set<string>()
  return value.map(rule => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error('invalid delivery rule')
    const { id, action = machine ? 'withhold' : undefined, match, since, salt } = rule as Partial<DeliveryRule>
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)
      || (action !== 'withhold' && (machine || action !== 'deliver'))
      || typeof since !== 'number' || !Number.isSafeInteger(since) || since < 0
      || !match || !['host', 'command', 'path'].includes(match.kind)
      || typeof match.pattern !== 'string' || !match.pattern.trim()
      || (match.mode !== undefined && (match.kind !== 'command' || match.mode !== 'purpose' || !isCommandPurpose(match.pattern)))
      || (match.kind === 'path' && !path.posix.isAbsolute(match.pattern) && !path.win32.isAbsolute(match.pattern))) {
      throw new Error('invalid delivery rule')
    }
    if (action === 'withhold' && (typeof salt !== 'string' || salt.length === 0)) throw new Error('invalid delivery rule salt')
    seen.add(id)
    const normalized = match.kind === 'command' && match.mode === 'purpose'
      ? { kind: match.kind, pattern: match.pattern, mode: match.mode }
      : { kind: match.kind, pattern: match.pattern }
    return { id, action, match: normalized, since, ...(salt === undefined ? {} : { salt }) }
  })
}

function machineRuleFile(): string { return path.join(os.homedir(), '.redlog', 'delivery-exclude-rules.json') }

function loadMachineRules(): DeliveryRule[] {
  // Transitional storage specified by T033 until Spec 073 owns machine.yaml.
  const file = machineRuleFile()
  let raw: string
  try { raw = fs.readFileSync(file, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error('cannot read machine delivery rules')
  }
  let parsed: unknown
  try { parsed = JSON.parse(raw) }
  catch { throw new Error('invalid machine delivery rules') }
  return parseRules(parsed, true)
}

export function loadDeliveryRules(config: Pick<RedLogConfig, 'delivery'>): DeliveryRules {
  return {
    project: config.delivery === undefined ? [] : parseRules(config.delivery?.rules, false),
    machine: loadMachineRules()
  }
}

export function saveDeliveryRules(dir: string, scope: DeliveryRuleScope, rules: readonly DeliveryRule[]): void {
  const checked = parseRules(rules, scope === 'machine')
  if (scope === 'project') {
    writeProjectDeliveryRules(dir, checked)
    return
  }
  const file = machineRuleFile()
  mkdirPrivate(path.dirname(file))
  writePrivateFileAtomic(file, JSON.stringify(checked) + '\n')
}

/** Read policy and effective scope from the same config view for API and IPC. */
export function readDeliveryPolicy(dir: string) {
  const settings = readProjectDeliverySettings(dir)
  return { rules: loadDeliveryRules(settings), scope: settings.scope }
}
