// Spec 077 FR-093. Change a disposable source copy, never the checkout or the
// production build. Every mutation must fail a named assertion that passes on
// the unchanged copy. A test runner or compile failure does not count.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../', import.meta.url))
const deliver = 'deliver.ts'
const state = 'state.ts'
const deliverTest = 'deliver.test.ts'
const rules = 'rules.ts'
const ruleConflict = ": { state: 'ask', reason: 'rule-scope-conflict', ruleId: machine.id, ruleLabel: machine.match.pattern, scopeEntry }"
const conflictCase = 'holds a machine-rule conflict as unanswered'
const stateTest = 'state.test.ts'
const askedCase = 'a row that is `unanswered` is in no delivered id'
const countCase = 'every withheld reason equals the number of rows the state gives that reason'

const mutations = [
  ['skip state', deliver, 'const state = deliveryOf(row, context)',
    "const state = { state: 'deliver', reason: 'in-scope' }", deliverTest, askedCase],
  ['skip masking', deliver, 'const masked = maskDeliveredRow(row, request.replacementsOf(row.id), request.redact)',
    'const masked = { row, changed: false }', deliverTest, 'an automatic mask is applied before yielding the row'],
  ['skip derived state', state, 'const source = sourceOf(row, context)',
    'const source = undefined', stateTest, 'a cleared command: the derived row is withheld as cleared'],
  ['deliver asks', deliver, "if (state.state === 'deliver') {",
    "if (state.state === 'deliver' || state.state === 'ask') {", deliverTest, askedCase],
  ['ignore exclusions', state, "if (effect === 'withhold') return { state: 'withhold', reason: 'operator-excluded' }",
    "if (effect === 'withhold') return scopeState(row, systemPass, context)", stateTest, 'a `withhold` mark beats in-scope'],
  ['count asks as outside', deliver, "state.reason : 'unanswered'", "state.reason : 'out-of-scope'", deliverTest, countCase],
  ['count asks as excluded', deliver, "state.reason : 'unanswered'", "state.reason : 'operator-excluded'", deliverTest, countCase],
  ['let the machine rule win a conflict', rules, ruleConflict, ": { state: 'withhold', reason: 'operator-excluded' }", deliverTest, conflictCase],
  ['let scope win a conflict', rules, ruleConflict, ": { state: 'deliver', reason: 'rule' }", deliverTest, conflictCase]
] as const

type Report = {
  testResults: Array<{ assertionResults: Array<{ fullName: string; status: string; failureMessages: string[] }> }>
}

let scratch: string
beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'redlog-delivery-mutations-'))
  cpSync(path.join(root, 'src'), path.join(scratch, 'src'), { recursive: true })
  const hookDir = path.join(scratch, 'hooks')
  mkdirSync(hookDir)
  cpSync(path.join(root, 'hooks', 'command-class.json'), path.join(hookDir, 'command-class.json'))
  const testDir = path.join(scratch, 'test', 'delivery')
  mkdirSync(testDir, { recursive: true })
  for (const file of [deliverTest, stateTest]) {
    cpSync(path.join(root, 'test', 'delivery', file), path.join(testDir, file))
  }
  symlinkSync(path.join(root, 'node_modules'), path.join(scratch, 'node_modules'), 'junction')
  writeFileSync(path.join(scratch, 'vitest.config.mjs'), "export default { cacheDir: 'cache', test: { maxWorkers: 1 } }\n")
}, 30_000)

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true })
})

function run(file: string, name: string, status: 'passed' | 'failed'): void {
  const reportPath = path.join(scratch, 'report.json')
  rmSync(reportPath, { force: true })
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const runner = path.join(root, 'node_modules', 'vitest', 'vitest.mjs')
  const result = spawnSync(process.execPath, [
    runner, 'run', 'test/delivery/' + file, '-t', escapedName,
    '--configLoader', 'native', '--reporter=json', '--outputFile', reportPath
  ], { cwd: scratch, encoding: 'utf8', timeout: 20_000 })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr).toBe(status === 'passed' ? 0 : 1)
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report
  const assertions = report.testResults.flatMap(entry => entry.assertionResults)
  const matching = assertions.filter(assertion => assertion.fullName.includes(name) && assertion.status !== 'pending')
  expect(matching.map(assertion => assertion.status)).toEqual([status])
  if (status === 'failed') expect(matching[0].failureMessages.join('\n')).toContain('AssertionError')
}

it.each(mutations)('detects an unsafe delivery change: %s', (_name, file, before, after, test, testName) => {
  const modulePath = path.join(scratch, 'src', 'core', 'delivery', file)
  const source = readFileSync(modulePath, 'utf8')
  expect(source.split(before)).toHaveLength(2)
  run(test, testName, 'passed')
  try {
    writeFileSync(modulePath, source.replace(before, after))
    run(test, testName, 'failed')
  } finally {
    writeFileSync(modulePath, source)
  }
}, 45_000)
