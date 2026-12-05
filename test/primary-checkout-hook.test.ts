// .githooks/pre-commit refuses a commit in the primary checkout (D30, #872).
// Proved against a throwaway repository, never this one. The three cases are
// ordered steps on one repository (refused, then override, then a linked
// worktree needing a first commit), so they share a describe and run in order.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOOK = join(__dirname, '..', '.githooks', 'pre-commit')

let dir: string
let primary: string
let linked: string

// GIT_* removed so the test behaves the same when it is itself run from a hook.
function git(cwd: string, args: string[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v
  return spawnSync('git', args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' })
}

function ok(cwd: string, args: string[]): void {
  const r = git(cwd, args)
  expect(r.status, `git ${args.join(' ')}: ${r.stderr}`).toBe(0)
}

describe('pre-commit hook: primary checkout', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'redlog-hook-'))
    primary = join(dir, 'primary')
    linked = join(dir, 'linked')
    mkdirSync(primary)
    ok(primary, ['init', '-q', '-b', 'main'])
    mkdirSync(join(primary, '.githooks'))
    copyFileSync(HOOK, join(primary, '.githooks', 'pre-commit'))
    chmodSync(join(primary, '.githooks', 'pre-commit'), 0o755)
    for (const [k, v] of [
      ['core.hooksPath', '.githooks'],
      ['user.name', 'hook-test'],
      ['user.email', 'hook-test@example.invalid'],
      ['commit.gpgsign', 'false'],
      ['core.autocrlf', 'false']
    ]) ok(primary, ['config', k, v])
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('a commit in the primary checkout is refused', () => {
    ok(primary, ['add', '.githooks/pre-commit'])
    const r = git(primary, ['commit', '-q', '-m', 'first'])
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('primary checkout')
    expect(git(primary, ['rev-parse', '--verify', '-q', 'HEAD']).status).not.toBe(0)
  })

  it('the override lets one commit through', () => {
    const r = git(primary, ['commit', '-q', '-m', 'first'], { REDLOG_ALLOW_PRIMARY_COMMIT: '1' })
    expect(r.status, r.stderr).toBe(0)
    expect(git(primary, ['rev-parse', '--verify', '-q', 'HEAD']).status).toBe(0)
  })

  it('a commit in a linked worktree goes through', () => {
    ok(primary, ['worktree', 'add', '-q', linked, '-b', 'side'])
    writeFileSync(join(linked, 'side.txt'), 'side\n')
    ok(linked, ['add', 'side.txt'])
    const r = git(linked, ['commit', '-q', '-m', 'side'])
    expect(r.status, r.stderr).toBe(0)
    expect(git(linked, ['rev-list', '--count', 'HEAD']).stdout.trim()).toBe('2')
  })
})
