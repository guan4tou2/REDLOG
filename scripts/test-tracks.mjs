#!/usr/bin/env node
// The suite's two tracks (docs/TESTING.md, "Two tracks").
//
//   test:unit    every file not in test/native-tests.json: no child process, no
//                socket, no shell. Runs offline and inside a command sandbox.
//   test:native  the files in test/native-tests.json: real shells, PTYs,
//                loopback servers, spawned helpers.
//   platform     the native files plus the unit files that read the OS
//                (readPlatformTests below): what CI runs on Windows and macOS
//                for a pull request.
//
// `npm test` runs both, as one Vitest run, which is what CI shards and what the
// skip baseline counts. The list is checked, not trusted: test/setup.ts fails a
// file that is not on it and starts a process or uses a socket.
//
//   node scripts/test-tracks.mjs unit [vitest args]     run one track
//   node scripts/test-tracks.mjs native [vitest args]
//   node scripts/test-tracks.mjs platform [vitest args]
//   node scripts/test-tracks.mjs update <dir>...        rewrite the list from
//                                                       REDLOG_NATIVE_USE_LOG records
//
// `update` takes the records of full runs (ideally one per OS: a file can spawn
// only on Windows) and lists every file any of them saw use the machine. A file
// that skipped every case everywhere leaves no record and keeps its track; so
// does nothing to gate until one of its cases runs, and then the gate sees it.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const NATIVE_TESTS_FILE = path.join(root, 'test', 'native-tests.json')

/** The native-track files, repo-relative with `/`. */
export function readNativeTests(file = NATIVE_TESTS_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).files
}

// A unit-track file that reads the OS it runs on: its result can differ
// between Linux, macOS and Windows although it starts no process.
const READS_PLATFORM = /\bprocess\.platform\b|\bplatform\(\)|\bpath\.sep\b|\bsep\b|\bEOL\b|\bhomedir\(|\bgetuid\b|\brequires\(/

/**
 * The files whose result can depend on the OS (the `platform` track): every
 * native-track file, every unit-track file that reads the platform, and every
 * file test/skip-baseline.json lists for this OS (skipped or mustRun). CI runs
 * it on Windows and macOS for a pull request; a push to main runs the whole
 * suite there. Because every file with a recorded skip is in it, the per-OS
 * skip accounting counts the same skips as a whole run does.
 */
export function readPlatformTests(platform = process.platform) {
  const selected = new Set(readNativeTests())
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'test', 'skip-baseline.json'), 'utf8'))[platform] ?? {}
  for (const f of Object.keys(baseline.skippedFiles ?? {})) selected.add(f)
  for (const f of baseline.mustRun ?? []) selected.add(f)
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(rel)
      else if (/\.test\.tsx?$/.test(entry.name) && READS_PLATFORM.test(fs.readFileSync(path.join(root, rel), 'utf8'))) selected.add(rel)
    }
  }
  walk('test')
  return [...selected].filter((f) => fs.existsSync(path.join(root, f))).sort()
}

function update(dirs) {
  const seen = new Map()
  const recorded = new Set()
  for (const dir of dirs) {
    for (const name of fs.readdirSync(dir).filter((n) => /^native-use-.*\.jsonl$/.test(n))) {
      for (const line of fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean)) {
        const { file, uses } = JSON.parse(line)
        recorded.add(file)
        if (uses.length) seen.set(file, uses[0].detail)
      }
    }
  }
  if (seen.size === 0) {
    console.error('test-tracks: no records with a native use; was REDLOG_NATIVE_USE_LOG set for the run?')
    process.exit(1)
  }
  const current = JSON.parse(fs.readFileSync(NATIVE_TESTS_FILE, 'utf8'))
  const before = new Set(current.files)
  // A file whose every case skipped leaves no record (Vitest runs no hooks for
  // it), so nothing says what it would do: it keeps the track it had.
  for (const f of before) if (!recorded.has(f) && !seen.has(f)) seen.set(f, 'kept: no record, every case skipped')
  current.files = [...seen.keys()].sort()
  fs.writeFileSync(NATIVE_TESTS_FILE, JSON.stringify(current, null, 2) + '\n')
  const added = current.files.filter((f) => !before.has(f))
  const removed = [...before].filter((f) => !seen.has(f))
  console.log(`test-tracks: ${current.files.length} native files (+${added.length} -${removed.length})`)
  for (const f of added) console.log(`  + ${f}  (${seen.get(f)})`)
  for (const f of removed) console.log(`  - ${f}`)
}

function run(track, args) {
  const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs')
  const child = spawn(process.execPath, [vitest, 'run', ...args], {
    cwd: root, stdio: 'inherit', env: { ...process.env, REDLOG_TEST_TRACK: track }
  })
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2)
  if (cmd === 'unit' || cmd === 'native' || cmd === 'platform') run(cmd, rest)
  else if (cmd === 'update' && rest.length) update(rest)
  else {
    console.error('usage: test-tracks.mjs unit|native|platform [vitest args] | update <record dir>...')
    process.exit(2)
  }
}
