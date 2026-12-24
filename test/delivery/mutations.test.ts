// Spec 077 FR-093. Change a disposable source copy, never the checkout or the
// production build. Every mutation must fail a named assertion that passes on
// the unchanged copy. A test runner or compile failure does not count.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { requires } from '../helpers/requires'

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
// FR-093: the five changes to `deliver` must fail the FR-091 and FR-092
// properties themselves, not only the decision-table cases beside them.
const property = 'no-withheld.property.test.ts'
const noWithheldCase = "deliver(): no withheld secret is in the stream, and every delivered row's secrets are"
const maskedCase = 'deliver(): no planted denylist value is in the stream, and the redacted count is the rows that carried one'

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
  ['let scope win a conflict', rules, ruleConflict, ": { state: 'deliver', reason: 'rule' }", deliverTest, conflictCase],
  ['FR-091: skip state', deliver, 'const state = deliveryOf(row, context)',
    "const state = { state: 'deliver', reason: 'in-scope' }", property, noWithheldCase],
  ['FR-092: skip masking', deliver, 'const masked = maskDeliveredRow(row, request.replacementsOf(row.id), request.redact)',
    'const masked = { row, changed: false }', property, maskedCase],
  ['FR-091: skip derived state', state, 'const source = sourceOf(row, context)',
    'const source = undefined', property, noWithheldCase],
  ['FR-091: deliver asks', deliver, "if (state.state === 'deliver') {",
    "if (state.state === 'deliver' || state.state === 'ask') {", property, noWithheldCase],
  ['FR-091: ignore exclusions', state, "if (effect === 'withhold') return { state: 'withhold', reason: 'operator-excluded' }",
    "if (effect === 'withhold') return scopeState(row, systemPass, context)", property, noWithheldCase]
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
  for (const file of [deliverTest, stateTest, property, 'no-withheld-world.ts']) {
    cpSync(path.join(root, 'test', 'delivery', file), path.join(testDir, file))
  }
  // What the property file imports from the rest of test/.
  cpSync(path.join(root, 'test', 'helpers'), path.join(scratch, 'test', 'helpers'), { recursive: true })
  mkdirSync(path.join(scratch, 'test', 'kinds'))
  cpSync(path.join(root, 'test', 'kinds', 'examples.ts'), path.join(scratch, 'test', 'kinds', 'examples.ts'))
  cpSync(path.join(root, 'test', 'capabilities.json'), path.join(scratch, 'test', 'capabilities.json'))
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
  if (status === 'failed') {
    // Killed means the named test's own assertion failed, so the failure is
    // an AssertionError, never a TypeError or a fast-check wrapper. A property
    // must also report the counterexample it failed on.
    const failure = matching[0].failureMessages.join('\n')
    expect(failure.split('\n')[0]).toMatch(/^AssertionError\b/)
    if (file === property) expect(failure).toContain('Counterexample: ')
  }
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

// T056: the production build carries the code under test and none of the
// mutations. The mutations live only in this file and in the scratch copy; no
// switch selects one at run time. Compared with whitespace, quote style and
// trailing commas taken out, as the bundler rewrites those.
const normal = (code: string): string => code.replace(/\s+/g, '').replace(/"/g, "'").replace(/,([}\])])/g, '$1')
const jsUnder = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && d.name.endsWith('.js')).map((d) => path.join(d.parentPath, d.name))

requires('built-main').describe('the production build has no mutation branch (Spec 077 T056)', () => {
  it('out/main holds every original line and no mutated one, and nothing reads a mutation switch', () => {
    const built = normal(['main', 'preload'].flatMap((d) => jsUnder(path.join(root, 'out', d))).map((f) => readFileSync(f, 'utf8')).join('\n'))
    for (const [name, , before, after] of mutations) {
      expect(built.includes(normal(before)), `${name}: the original is in the build`).toBe(true)
      expect(built.includes(normal(after)), `${name}: the mutation is in the build`).toBe(false)
    }
    expect(built).not.toMatch(/MUTANT/i)
  })

  it('src/ never writes a mutation and never reads a mutation switch', () => {
    const files = readdirSync(path.join(root, 'src'), { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile() && /\.(ts|tsx)$/.test(d.name)).map((d) => path.join(d.parentPath, d.name))
    const source = normal(files.map((f) => readFileSync(f, 'utf8')).join('\n'))
    for (const [name, , , after] of mutations) expect(source.includes(normal(after)), name).toBe(false)
    expect(source).not.toMatch(/MUTANT/i)
  })
})
