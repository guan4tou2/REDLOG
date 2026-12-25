import { expectExecShell, expectNestedShells, runHookedShell } from './helpers/nested-shells'
import { spawnSync } from 'node:child_process'
import { it, expect } from 'vitest'
import { requires } from './helpers/requires'
import { type ShellTarget } from './helpers/zsh-pty'

// Split from bash-auto-capture.pty.test.ts so that a worker runs it beside
// the other parts instead of after them: nested shells, `exec` and a stdout that is not the terminal.
// The adapter and the harness are the same; see that file's header.

const target: ShellTarget = { prefix: [], toShellPath: (p) => p, label: 'local bash' }

const nestedPty = process.platform === 'win32' ? it.skip :
  requires('pty').ok && requires('zsh').ok ? it : it.skip

nestedPty.each([
  ['bash', 'zsh', 'bash'],
  ['bash', 'bash', 'bash']
] as const)('keeps three nested shells usable, with separate records (%s → %s → %s)', async (a, b, c) => {
  await expectNestedShells(target!, [a, b, c])
}, 110_000)
// #849: one pty serves a shell whose stdout and stderr are the same terminal.
// When the operator has pointed one of them elsewhere, merging would send it
// to the wrong place and into the record, so the relay declines the command:
// it runs on the shell's own descriptors, and the record says `not-captured`.
// Bash draws its prompt on stderr, so here it is stdout that is sent away.
nestedPty('leaves a command alone when the shell\'s stdout is not its terminal, and says not-captured (#849)', async () => {
  const line = 'echo out-x; echo err-x >&2'
  const run = await runHookedShell(target, 'bash', [
    { line: 'exec 3>&1 >>"$HOME/out.log"', promptLevel: 1 },
    { line, promptLevel: 1 },
    { line: 'exec >&3 3>&-', promptLevel: 1 },
    { line: 'cat "$HOME/out.log"', promptLevel: 1 }
  ])
  expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
  const shown = run.steps[1].output.split(/\r?\n/)
  expect(shown).toContain('err-x')
  expect(shown, 'stdout came back onto the screen').not.toContain('out-x')
  expect(run.steps[3].output.split(/\r?\n/), 'stdout did not reach the file it was sent to').toContain('out-x')
  const end = run.spooledEvents!.find(row => row.command === line && row.subtype === 'command_end')!
  expect(end).toMatchObject({ completeness: 'metadata-only', output_disposition: 'not-captured' })
  expect(end).not.toHaveProperty('stdout')
}, 60_000)

// These checks compare shell behaviour on every Bash. Where the system
// interpreter is 3.2, pin it explicitly even if PATH prefers a newer one.
const systemBash32 = process.platform !== 'win32'
  && spawnSync('/bin/bash', ['-c', '(( BASH_VERSINFO[0] == 3 && BASH_VERSINFO[1] == 2 ))']).status === 0

const execPty = process.platform === 'win32' ? it.skip : requires('pty').ok ? it : it.skip
const execBash = systemBash32 ? '/bin/bash' : undefined

execPty('closes the replaced Bash record and keeps its tty (exec bash)', async () => {
  await expectExecShell(target, 'bash', 'exec bash', execBash)
}, 60_000)

execPty('records failed execs with their exit status and leaves Bash running', async () => {
  const failed = ['exec no-such-shell', 'exec "$HOME/bash"']
  const run = await runHookedShell(target, 'bash', [...failed, 'echo survived-exec'].map(line =>
    ({ line, promptLevel: 1 })), 'shopt -s execfail; mkdir "$HOME/bash"', execBash)
  expect(run.ok, run.error).toBe(true)
  const events = run.spooledEvents!
  const next = events.find(row => row.command === 'echo survived-exec' && row.subtype === 'command_end')!
  expect(next?.exit_code).toBe(0)
  expect(run.steps[2].output.split('\n')).toContain('survived-exec')
  for (const [index, line] of failed.entries()) {
    const start = events.find(row => row.command === line && row.subtype === 'command_start')!
    const rows = events.filter(row => row.command_id === start.command_id)
    expect(rows.map(row => row.subtype), line).toEqual(['command_start', 'command_end'])
    expect(rows[1]).toMatchObject({ exit_code: index === 0 ? 127 : 126, terminalId: next.terminalId })
  }
  expect(events.find(row => row.command === failed[1] && row.subtype === 'command_start'))
    .toMatchObject({ class: 'native' })
}, 60_000)
