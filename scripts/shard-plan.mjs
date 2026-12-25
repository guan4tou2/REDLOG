// Which unit-test files each CI shard runs, chosen by how long each file took.
//
// Vitest's own `--shard` sorts files by a hash of their path and cuts the list
// into equal counts. A file count is not a duration: 1,055 files where the
// slowest 20 take half the time put the PTY suites wherever their hashes
// happened to fall, and on main the two ubuntu shards ran 307 s and 191 s. The
// leg is as slow as its slowest shard.
//
// So the files are dealt by measured duration instead: longest first, each to
// the shard with the least work so far (greedy LPT). The durations come from
// test/shard-timings.json, one map per OS, refreshed from CI's own JUnit
// reports with `node scripts/shard-timings.mjs`. A file the map does not know
// (new, or renamed) counts as `defaultMs`; it lands somewhere and the next
// refresh weighs it properly. Every file also costs `overheadMs` on top of
// its cases (a fork, an environment, its imports), which the JUnit times leave
// out and which a shard of many small files pays many times.
//
// Nothing here reads the clock or the machine, so every shard of a run
// computes the same plan from the same file list, and each file is in exactly
// one shard (test/shard-plan.test.ts).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const TIMINGS_FILE = path.join(root, 'test', 'shard-timings.json')

/** `{ defaultMs, overheadMs, durations }` for one OS, from the committed timing file. */
export function readTimings(platform = process.platform, file = TIMINGS_FILE) {
  const all = JSON.parse(fs.readFileSync(file, 'utf8'))
  return { defaultMs: all.defaultMs, overheadMs: all.overheadMs, durations: all[platform] ?? {} }
}

/**
 * Deals `files` (repo-relative, `/`-separated) into `count` shards.
 * Returns `count` arrays of files, each sorted by path.
 */
export function planShards(files, count, timings = {}) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`shard count must be a positive integer, got ${count}`)
  const weight = weigher(timings)
  // Longest first; equal weights by path, so the order never depends on the
  // order the glob returned.
  const order = [...new Set(files)].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))
  const shards = Array.from({ length: count }, () => ({ total: 0, files: [] }))
  for (const f of order) {
    // The least loaded shard; on a tie, the lowest index.
    let target = shards[0]
    for (const s of shards) if (s.total < target.total) target = s
    target.files.push(f)
    target.total += weight(f)
  }
  return shards.map((s) => s.files.sort())
}

/** The planned work per shard, in ms — what the plan expects each leg to take. */
export function shardTotals(plan, timings = {}) {
  const weight = weigher(timings)
  return plan.map((files) => files.reduce((sum, f) => sum + weight(f), 0))
}

/** A file's planned cost in ms: its recorded duration, or the default, plus the per-file overhead. */
export function weigher({ durations = {}, defaultMs = 1000, overheadMs = 0 } = {}) {
  return (f) => (durations[f] ?? defaultMs) + overheadMs
}
