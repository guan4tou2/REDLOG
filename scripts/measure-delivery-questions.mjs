#!/usr/bin/env node
// Spec 077 T030 — measure SC-003 (how many questions the export dialog asks) on
// a labelled sample.
//
//   node scripts/measure-delivery-questions.mjs [--day1 <file>] [--day2 <file>] [--scope <file>]
//
// Each sample file is NDJSON, one row per line, as test/fixtures/delivery/
// generate-engagement-a.mjs writes it. Defaults to the committed fixture. An
// operator's own sample is passed by path and is never committed.
//
// Prints SC-003's three numbers as ruling 27 reads them: the first export does
// not count the groups whose every row is a `dns` row, and says how many there
// were. Exits 0 when all three are within, 1 otherwise, 2 when the test stopped
// before it wrote a measurement.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixtures = path.join(root, 'test', 'fixtures', 'delivery')
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(name)
  return path.resolve(i >= 0 && args[i + 1] ? args[i + 1] : fallback)
}
const day1 = flag('--day1', path.join(fixtures, 'engagement-a.ndjson'))
const day2 = flag('--day2', path.join(fixtures, 'engagement-a-day2.ndjson'))
const scope = flag('--scope', path.join(fixtures, 'engagement-a.scope.json'))
const out = path.join(os.tmpdir(), `redlog-measure-${process.pid}-${Date.now()}.json`)

spawnSync(
  process.execPath,
  [path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'test/delivery/question-measure.test.ts', '--maxWorkers=1'],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, REDLOG_MEASURE_DAY1: day1, REDLOG_MEASURE_DAY2: day2, REDLOG_MEASURE_SCOPE: scope, REDLOG_MEASURE_OUT: out }
  }
)

if (!fs.existsSync(out)) {
  console.error('No measurement was written: the test stopped before it finished (see the output above).')
  process.exit(2)
}
const result = JSON.parse(fs.readFileSync(out, 'utf-8'))
fs.rmSync(out, { force: true })

const rows = [
  ['first export answers ', result.first, 30, `SC-003 ≤ 30; ${result.dnsGroups.day1} DNS-only groups not counted, ${result.firstWithDns} with them`],
  ['second export answers', result.second, 10, 'SC-003 ≤ 10'],
  ['misgrouped rows      ', result.misgrouped, 20, 'SC-003 ≤ 20']
]
let ok = true
for (const [name, n, limit, note] of rows) {
  const within = n <= limit
  if (!within) ok = false
  console.log(`${name}  ${String(n).padEnd(4)} (${note})  ${within ? 'within' : 'over'}`)
}
process.exit(ok ? 0 : 1)
