import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { planShards, readTimings, shardTotals, weigher } from '../scripts/shard-plan.mjs'

// CI's unit legs each run `npm test -- --shard=n/m`, and each computes the plan
// for itself (test/helpers/duration-sequencer.ts). A file in no shard is a test
// nobody runs and nothing reports; a file in two runs twice and is counted
// twice by `unit skips`. So the plan is checked against the real file list,
// with the real timing file, for every OS and shard count the matrix uses.

const root = path.resolve(__dirname, '..')

/** What vitest.config.ts includes: test/**\/*.test.ts and *.test.tsx. */
function testFiles(dir = path.join(root, 'test'), out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) testFiles(p, out)
    else if (/\.test\.tsx?$/.test(e.name)) out.push(path.relative(root, p).split(path.sep).join('/'))
  }
  return out
}

const files = testFiles()
const legs = [['linux', 2], ['win32', 2], ['darwin', 3]] as const

describe('the CI shard plan', () => {
  it.each(legs)('puts every %s test file in exactly one of its %i shards', (platform, count) => {
    const plan = planShards(files, count, readTimings(platform))
    expect(plan).toHaveLength(count)
    const dealt = plan.flat()
    expect(new Set(dealt).size, 'a file is in two shards').toBe(dealt.length)
    expect([...dealt].sort()).toEqual([...files].sort())
    for (const shard of plan) expect(shard.length, 'an empty shard').toBeGreaterThan(0)
  })

  it.each(legs)('gives the same %s plan whatever order the files are listed in', (platform, count) => {
    const timings = readTimings(platform)
    expect(planShards([...files].reverse(), count, timings)).toEqual(planShards(files, count, timings))
  })

  it.each(legs)('keeps the %s shards within a few seconds of each other by recorded time', (platform, count) => {
    const timings = readTimings(platform)
    const totals = shardTotals(planShards(files, count, timings), timings)
    // Greedy longest-first is within the longest single file of even.
    const longest = Math.max(...files.map(weigher(timings)))
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(longest)
  })

  it('weighs a file the timing file does not know as the default, and still places it', () => {
    const durations = { 'test/a.test.ts': 5000, 'test/b.test.ts': 3000 }
    const plan = planShards(['test/a.test.ts', 'test/b.test.ts', 'test/new.test.ts'], 2, { durations, defaultMs: 2500 })
    expect(plan).toEqual([['test/a.test.ts'], ['test/b.test.ts', 'test/new.test.ts']])
  })

  it('deals longest first to the least loaded shard', () => {
    const durations = { 'test/a.test.ts': 7, 'test/b.test.ts': 5, 'test/c.test.ts': 4, 'test/d.test.ts': 3, 'test/e.test.ts': 1 }
    const plan = planShards(Object.keys(durations), 2, { durations })
    expect(plan).toEqual([['test/a.test.ts', 'test/d.test.ts'], ['test/b.test.ts', 'test/c.test.ts', 'test/e.test.ts']])
    expect(shardTotals(plan, { durations })).toEqual([10, 10])
  })

  it('refuses a shard count that is not a positive integer', () => {
    expect(() => planShards(files, 0)).toThrow(/positive integer/)
  })
})
