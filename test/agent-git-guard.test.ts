// scripts/agent-git-guard.mjs: the git commands the subagent definitions forbid
// are refused with exit 2, and the reading ones they need still run.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..')
const GUARD = join(ROOT, 'scripts', 'agent-git-guard.mjs')

function run(input: string) {
  return spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8' })
}
const bash = (command: string) => run(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }))

describe('agent git guard', () => {
  it.each([
    'git commit -m x',
    'npm test && git push origin HEAD',
    'git -C ../other -c user.name=x commit -m y',
    'GIT_EDITOR=true git merge main',
    'rtk git stash',
    'git stash pop',
    'git add -A',
    'cd src\ngit add .',
    'gh pr create --fill',
    '(git push)'
  ])('refuses %j', (command) => {
    const r = bash(command)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('The caller commits')
  })

  it.each([
    'git status --short',
    'git log --oneline origin/main..HEAD',
    'git diff --stat',
    'git stash list',
    'git add src/a.ts',
    'git merge-base HEAD origin/main',
    'grep -rn "git push; git commit" docs',
    'gh pr view 12 --json baseRefName',
    'npm test'
  ])('lets %j through', (command) => {
    expect(bash(command).status).toBe(0)
  })

  it('lets input it cannot read through', () => {
    expect(run('not json').status).toBe(0)
    expect(run('{}').status).toBe(0)
  })

  it.each(['worker', 'reviewer', 'architect'])('%s runs it before each shell call', (agent) => {
    const frontmatter = readFileSync(join(ROOT, '.claude', 'agents', `${agent}.md`), 'utf8').split(/^---$/m)[1]
    expect(frontmatter).toContain('PreToolUse:')
    expect(frontmatter).toContain('scripts/agent-git-guard.mjs')
    const shells = /^tools:.*\bPowerShell\b/m.test(frontmatter) ? 'Bash|PowerShell' : 'Bash'
    expect(frontmatter).toContain(`matcher: "${shells}"`)
  })
})
