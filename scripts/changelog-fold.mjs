#!/usr/bin/env node
// Folds changelog.d/*.md into the Unreleased section of CHANGELOG.md, newest
// first, and deletes the fragments it folded.
//
// Why fragments: every PR used to add its entry at the top of Unreleased, so
// each merge left every other open PR conflicting in CHANGELOG.md, and each
// conflict cost a full CI round to resolve. A PR now adds one new file here,
// which nothing else touches. Run this when cutting a release (see
// docs/RELEASE_CHECKLIST.md), or whenever the Unreleased list should be read
// in one place.
//
// Order: the commit that added each fragment, newest first, as the entries at
// the top of Unreleased always were. A fragment not committed yet sorts first.
// Fragments added in the same commit go by name, later name first, so names
// that start with an issue or PR number keep the newest on top.
//
// Usage: node scripts/changelog-fold.mjs [--dry-run] [--root <dir>]
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const dry = args.includes('--dry-run')
const rootAt = args.indexOf('--root')
const root = rootAt >= 0 ? path.resolve(args[rootAt + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(root, 'changelog.d')
const changelog = path.join(root, 'CHANGELOG.md')

const fragments = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md') : []
if (fragments.length === 0) { console.log('changelog-fold: no fragments in changelog.d/'); process.exit(0) }

function addedAt(file) {
  try {
    const out = execFileSync('git', ['log', '--diff-filter=A', '--format=%ct', '--', path.join('changelog.d', file)], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return out ? Number(out.split('\n').pop()) : Infinity
  } catch { return Infinity }
}

const entries = fragments
  .map((file) => ({ file, at: addedAt(file), text: fs.readFileSync(path.join(dir, file), 'utf8').trim() }))
  .filter((e) => {
    if (e.text) return true
    console.log(`changelog-fold: ${e.file} is empty; skipped and kept`)
    return false
  })
  .sort((a, b) => (b.at - a.at) || b.file.localeCompare(a.file, 'en', { numeric: true }))

const text = fs.readFileSync(changelog, 'utf8')
const heading = '## Unreleased\n'
const at = text.indexOf(heading)
if (at < 0) { console.error('changelog-fold: CHANGELOG.md has no "## Unreleased" heading'); process.exit(1) }
const insertAt = at + heading.length
const block = '\n' + entries.map((e) => e.text).join('\n') + '\n'
// The entries already under Unreleased continue the same list, with no blank
// line between; anything else (the next release's heading) gets one.
const rest = text.slice(insertAt).replace(/^\n+/, '')
const next = text.slice(0, insertAt) + block + (rest.startsWith('- ') ? '' : '\n') + rest

if (dry) { process.stdout.write(block); process.exit(0) }
fs.writeFileSync(changelog, next)
for (const e of entries) fs.rmSync(path.join(dir, e.file))
console.log(`changelog-fold: folded ${entries.length} fragment(s) into Unreleased: ${entries.map((e) => e.file).join(', ')}`)
