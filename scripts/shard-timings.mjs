#!/usr/bin/env node
// Refreshes one OS's durations in test/shard-timings.json from Vitest JUnit
// reports — the `unit-report-<os>-<n>` artifacts every CI unit leg uploads.
//
//   gh run download <run-id> -p 'unit-report-ubuntu-latest-*' -D reports/<run-id>/linux
//   node scripts/shard-timings.mjs --platform linux reports/*/linux/*/unit-junit.xml
//
// Give it every shard's report for that OS: the OS's map is replaced, not
// merged, so a deleted file drops out. Reports from several runs may be given
// together, and a file then weighs its median: one run's times are noisy (the
// same Windows shard took 759 s of cases in one attempt and 438 s in the
// next). Durations are rounded to 100 ms so a refresh changes only the lines
// that moved.
import fs from 'node:fs'
import { TIMINGS_FILE } from './shard-plan.mjs'

const args = process.argv.slice(2)
const at = args.indexOf('--platform')
if (at < 0 || !args[at + 1]) {
  console.error('usage: shard-timings.mjs --platform <linux|darwin|win32> <unit-junit.xml>...')
  process.exit(2)
}
const platform = args.splice(at, 2)[1]
if (args.length === 0) {
  console.error('shard-timings: no JUnit reports given')
  process.exit(2)
}

const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unescape(m[1]) : undefined }

const samples = {}
for (const file of args) {
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/<testsuite\s[^>]*>/g)) {
    const name = attr(m[0], 'name')?.split('\\').join('/')
    const seconds = Number(attr(m[0], 'time'))
    if (!name || !Number.isFinite(seconds)) continue
    ;(samples[name] ??= []).push(seconds)
  }
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
const durations = Object.fromEntries(Object.entries(samples)
  .map(([name, xs]) => [name, Math.max(100, Math.round(median(xs) * 10) * 100)]))
const count = Object.keys(durations).length
if (count === 0) {
  console.error('shard-timings: the reports list no test files')
  process.exit(1)
}

const all = JSON.parse(fs.readFileSync(TIMINGS_FILE, 'utf8'))
all[platform] = Object.fromEntries(Object.entries(durations).sort(([a], [b]) => (a < b ? -1 : 1)))
fs.writeFileSync(TIMINGS_FILE, JSON.stringify(all, null, 2) + '\n')
const total = Object.values(durations).reduce((a, b) => a + b, 0)
console.log(`shard-timings: ${platform}: ${count} files, ${(total / 1000).toFixed(0)} s in all`)
