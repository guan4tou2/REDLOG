import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { requires } from './helpers/requires'

// #15: the Claude Code cause bridge, run as Claude Code runs it — the hook
// script with the hook's JSON on stdin, and the env script sourced in the
// shell of a Bash tool command — by the real sh, bash and zsh. The agent sees
// none of it: every step is silent and exits 0, whatever it is given.

const HOOK = path.resolve(__dirname, '../hooks/redlog-agent-cause.sh')
const ENV = path.resolve(__dirname, '../hooks/redlog-agent-cause-env.sh')
const SESSION = '0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'
const posix = requires('posix-shell')
const shells = (['sh', 'bash', 'zsh'] as const).filter((s) => s === 'sh' ? posix.ok : requires(s).ok)
// Not on Windows: the bridge is not offered there (setCauseBridge refuses, and
// test/agent-cause-bridge.test.ts checks that on every OS), because Claude
// Code's PowerShell tool never runs CLAUDE_ENV_FILE and its Git Bash path is
// unverified (#163). These cases would test a setup no Windows user can make.
// The shared stamp in shell-common.sh does run there: test/git-bash-direct-send.test.ts.

let dir: string
let causes: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cause-'))
  causes = path.join(dir, 'causes')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function hook(step: string, input: string, env: Record<string, string> = {}): { stdout: string; stderr: string; status: number | null } {
  const r = spawnSync('sh', [HOOK, step], { input, encoding: 'utf-8', env: { PATH: process.env.PATH ?? '', HOME: dir, REDLOG_CAUSE_DIR: causes, ...env } })
  return { stdout: r.stdout, stderr: r.stderr, status: r.status }
}
const call = (id: string, extra = ''): string => `{"session_id":"${SESSION}","transcript_path":"/x.jsonl","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"echo hi"${extra}},"tool_use_id":"${id}"}`

/** What a Bash tool command's shell sees after sourcing the env script. */
function bashTool(shell: string, env: Record<string, string> = {}): { out: string; stderr: string; status: number | null } {
  const script = `. '${ENV}'; printf '%s|%s|%s' "\${REDLOG_CAUSE_ID-unset}" "\${REDLOG_CAUSE_SESSION-unset}" "\${REDLOG_CAUSE_AGENT-unset}"`
  const args = shell === 'zsh' ? ['-f', '-c', `setopt nomatch; ${script}`] : ['-c', script]
  const r = spawnSync(shell, args, { encoding: 'utf-8', env: { PATH: process.env.PATH ?? '', HOME: dir, REDLOG_CAUSE_DIR: causes, CLAUDE_CODE_SESSION_ID: SESSION, ...env } })
  return { out: r.stdout, stderr: r.stderr, status: r.status }
}

describe.skipIf(!posix.ok || process.platform === 'win32')('the cause bridge hook', () => {
  it('marks a Bash call in flight with an empty file named by its id, and prints nothing', () => {
    const r = hook('pre', call('toolu_01A'))
    expect(r).toEqual({ stdout: '', stderr: '', status: 0 })
    const files = fs.readdirSync(path.join(causes, SESSION))
    expect(files).toEqual(['pending.toolu_01A'])
    // Identifiers only: the command text is never written anywhere.
    expect(fs.statSync(path.join(causes, SESSION, files[0])).size).toBe(0)
  })

  it('reads the top-level tool_use_id, not one written inside the command', () => {
    hook('pre', call('toolu_real', ',"description":"\\"tool_use_id\\":\\"toolu_fake\\""'))
    expect(fs.readdirSync(path.join(causes, SESSION))).toEqual(['pending.toolu_real'])
  })

  it.each([
    ['nothing', ''],
    ['not JSON', 'garbage'],
    ['no tool_use_id', `{"session_id":"${SESSION}"}`],
    ['a session id that is a path', '{"session_id":"../../etc","tool_use_id":"toolu_1"}'],
    ['a tool_use_id that is a path', `{"session_id":"${SESSION}","tool_use_id":"../x"}`],
    ['the key twice', `{"session_id":"${SESSION}","tool_use_id":"toolu_1","x":{"tool_use_id":"toolu_2"}}`]
  ])('given %s, writes nothing and still exits 0 silently', (_name, input) => {
    expect(hook('pre', input)).toEqual({ stdout: '', stderr: '', status: 0 })
    expect(fs.existsSync(causes) ? fs.readdirSync(causes).flatMap((s) => fs.readdirSync(path.join(causes, s))) : []).toEqual([])
  })

  it('adds the env line to CLAUDE_ENV_FILE once, however often the session starts', () => {
    const envFile = path.join(dir, 'sessionstart-hook-0.sh')
    fs.writeFileSync(envFile, 'export OTHER=1\n')
    for (let i = 0; i < 3; i++) expect(hook('session-start', `{"session_id":"${SESSION}"}`, { CLAUDE_ENV_FILE: envFile }).status).toBe(0)
    const lines = fs.readFileSync(envFile, 'utf-8').trimEnd().split('\n')
    expect(lines).toEqual(['export OTHER=1', `if [ -r '${ENV}' ]; then . '${ENV}'; fi`])
  })

  it('removes a call when it finishes, the waiting calls at the end of a turn, and the session at its end', () => {
    hook('pre', call('toolu_A')); hook('pre', call('toolu_B'))
    hook('done', call('toolu_A'))
    expect(fs.readdirSync(path.join(causes, SESSION))).toEqual(['pending.toolu_B'])
    hook('stop', `{"session_id":"${SESSION}"}`)
    expect(fs.readdirSync(path.join(causes, SESSION))).toEqual([])
    hook('end', `{"session_id":"${SESSION}"}`)
    expect(fs.existsSync(path.join(causes, SESSION))).toBe(false)
  })
})

describe.skipIf(shells.length === 0 || process.platform === 'win32')('the Bash tool shell', () => {
  for (const shell of shells) {
    describe(shell, () => {
      it('finds the one call in flight, claims it and exports it', () => {
        hook('pre', call('toolu_01A'))
        expect(bashTool(shell)).toEqual({ out: `toolu_01A|${SESSION}|claude-code`, stderr: '', status: 0 })
        expect(fs.readdirSync(path.join(causes, SESSION))).toEqual(['claimed.toolu_01A'])
      })

      it('links a call started while an earlier one still runs to its own id', () => {
        hook('pre', call('toolu_long')); bashTool(shell)
        hook('pre', call('toolu_next'))
        expect(bashTool(shell).out).toBe(`toolu_next|${SESSION}|claude-code`)
      })

      it('links neither of two calls in flight at once, and clears a value inherited from a parent', () => {
        hook('pre', call('toolu_A')); hook('pre', call('toolu_B'))
        expect(bashTool(shell, { REDLOG_CAUSE_ID: 'toolu_parent', REDLOG_CAUSE_SESSION: 'other', REDLOG_CAUSE_AGENT: 'claude-code' }))
          .toEqual({ out: 'unset|unset|unset', stderr: '', status: 0 })
        expect(fs.readdirSync(path.join(causes, SESSION)).sort()).toEqual(['pending.toolu_A', 'pending.toolu_B'])
      })

      it('links nothing outside a Claude Code session, or with no call in flight', () => {
        expect(bashTool(shell).out).toBe('unset|unset|unset')
        hook('pre', call('toolu_A'))
        expect(bashTool(shell, { CLAUDE_CODE_SESSION_ID: '' }).out).toBe('unset|unset|unset')
        expect(bashTool(shell, { CLAUDE_CODE_SESSION_ID: '../x' }).out).toBe('unset|unset|unset')
      })

      it('still knows its call when it cannot write the claim (a sandboxed Bash tool)', () => {
        hook('pre', call('toolu_A'))
        fs.chmodSync(path.join(causes, SESSION), 0o500)
        try {
          // root writes anyway, and then the claim is simply made.
          expect(bashTool(shell).out).toBe(`toolu_A|${SESSION}|claude-code`)
        } finally { fs.chmodSync(path.join(causes, SESSION), 0o700) }
      })

      it('leaves the command shell as it found it: no output, status 0, no helper left defined', () => {
        hook('pre', call('toolu_A'))
        const probe = shell === 'zsh'
          ? `. '${ENV}'; echo "rc=$?"; (( $+functions[_redlog_cause_pick] )) && echo leaked; echo "\${_rc_one-none}"`
          : `. '${ENV}'; echo "rc=$?"; type _redlog_cause_pick >/dev/null 2>&1 && echo leaked; echo "\${_rc_one-none}"`
        const r = spawnSync(shell, shell === 'zsh' ? ['-f', '-c', probe] : ['-c', probe], { encoding: 'utf-8', env: { PATH: process.env.PATH ?? '', HOME: dir, REDLOG_CAUSE_DIR: causes, CLAUDE_CODE_SESSION_ID: SESSION } })
        expect(r.stdout).toBe('rc=0\nnone\n')
        expect(r.stderr).toBe('')
      })
    })
  }
})
