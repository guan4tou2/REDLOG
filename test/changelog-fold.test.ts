import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// scripts/changelog-fold.mjs: a PR's entry is a file in changelog.d/, so no
// two PRs edit CHANGELOG.md, and the fold puts them back in release order.

const SCRIPT = path.join(__dirname, '..', 'scripts', 'changelog-fold.mjs')
let root = ''
const git = (...a: string[]): string => execFileSync('git', a, { cwd: root, encoding: 'utf8' })
const fold = (...a: string[]): { status: number | null; out: string } => {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', root, ...a], { encoding: 'utf8' })
  return { status: r.status, out: r.stdout + r.stderr }
}
const write = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), text)
}
const commitAt = (file: string, when: number): void => {
  git('add', file)
  execFileSync('git', ['commit', '-q', '-m', file], { cwd: root, env: { ...process.env, GIT_AUTHOR_DATE: `@${when} +0000`, GIT_COMMITTER_DATE: `@${when} +0000` } })
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-changelog-'))
  git('init', '-q')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'user.name', 'test')
  git('config', 'commit.gpgsign', 'false')
  write('CHANGELOG.md', '# CHANGELOG\n\n## Unreleased\n\n- **Older entry.** Already there.\n\n## v1.0.0\n')
  write('changelog.d/README.md', 'how to\n')
  commitAt('CHANGELOG.md', 1_000_000)
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('changelog fold', () => {
  it('puts the fragments at the top of Unreleased, newest first, and removes them', () => {
    write('changelog.d/a.md', '- **First merged.** One.\n')
    commitAt('changelog.d/a.md', 1_000_100)
    write('changelog.d/b.md', '- **Second merged.**\n  Two lines.\n')
    commitAt('changelog.d/b.md', 1_000_200)
    write('changelog.d/c.md', '- **Not committed yet.** Three.\n')
    const r = fold()
    expect(r.status).toBe(0)
    const text = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')
    expect(text).toBe('# CHANGELOG\n\n## Unreleased\n\n- **Not committed yet.** Three.\n- **Second merged.**\n  Two lines.\n- **First merged.** One.\n- **Older entry.** Already there.\n\n## v1.0.0\n')
    expect(fs.readdirSync(path.join(root, 'changelog.d'))).toEqual(['README.md'])
  })

  it('changes nothing with --dry-run, and nothing when there are no fragments', () => {
    write('changelog.d/a.md', '- **One.**\n')
    const before = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')
    expect(fold('--dry-run').out).toContain('- **One.**')
    expect(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')).toBe(before)
    expect(fs.existsSync(path.join(root, 'changelog.d/a.md'))).toBe(true)
    fs.rmSync(path.join(root, 'changelog.d/a.md'))
    expect(fold().out).toContain('no fragments')
    expect(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')).toBe(before)
  })

  it('puts a later name first among fragments added together', () => {
    write('changelog.d/99-older.md', '- **Ninety-nine.**\n')
    write('changelog.d/100-newer.md', '- **One hundred.**\n')
    git('add', 'changelog.d')
    execFileSync('git', ['commit', '-q', '-m', 'both'], { cwd: root, env: { ...process.env, GIT_AUTHOR_DATE: '@1000300 +0000', GIT_COMMITTER_DATE: '@1000300 +0000' } })
    expect(fold().status).toBe(0)
    expect(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')).toContain('## Unreleased\n\n- **One hundred.**\n- **Ninety-nine.**\n- **Older entry.**')
  })

  it('keeps a blank line before the next release when Unreleased was empty', () => {
    write('CHANGELOG.md', '# CHANGELOG\n\n## Unreleased\n\n## v1.0.0\n')
    write('changelog.d/a.md', '- **Only.**\n')
    expect(fold().status).toBe(0)
    expect(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')).toBe('# CHANGELOG\n\n## Unreleased\n\n- **Only.**\n\n## v1.0.0\n')
  })

  it('keeps an empty fragment and folds the rest', () => {
    write('changelog.d/empty.md', '\n')
    write('changelog.d/real.md', '- **Real.**\n')
    expect(fold().status).toBe(0)
    expect(fs.existsSync(path.join(root, 'changelog.d/empty.md'))).toBe(true)
    expect(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')).toContain('## Unreleased\n\n- **Real.**\n- **Older entry.**')
  })
})
