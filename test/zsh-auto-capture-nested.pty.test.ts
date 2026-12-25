import { expectExecShell, expectNestedShells, runHookedShell } from './helpers/nested-shells'
import { it, expect } from 'vitest'
import { requires } from './helpers/requires'
import { findShellTarget, type ShellTarget } from './helpers/zsh-pty'

// Split from zsh-auto-capture.pty.test.ts so that a worker runs it beside
// the other parts instead of after them: nested shells, `exec`, a theme's precmd and a stderr that is not the terminal.
// The adapter and the harness are the same; see that file's header.

const target: ShellTarget | null = findShellTarget()

const nestedPty = process.platform === 'win32' || !target ? it.skip :
  requires('pty').ok && requires('bash').ok ? it : it.skip

nestedPty.each([
  ['zsh', 'bash', 'zsh'],
  ['zsh', 'zsh', 'zsh']
] as const)('keeps three nested shells usable, with separate records (%s → %s → %s)', async (a, b, c) => {
  await expectNestedShells(target!, [a, b, c])
}, 110_000)


nestedPty.each(['exec zsh', 'exec zsh -l', 'exec $SHELL', 'exec env FOO=1 zsh'])(
  'closes the replaced shell’s record and keeps its tty (%s)', async (line) => {
    await expectExecShell(target!, 'zsh', line)
  }, 60_000
)

nestedPty('recovers when a theme replaces precmd_functions', async () => {
  const assignment = 'precmd_functions=(my_theme_precmd)'
  const commands = [assignment, 'stty -g', 'echo second-after-theme', 'cat "$HOME/theme.log"']
  const run = await runHookedShell(target!, 'zsh', commands.map(line => ({ line, promptLevel: 1 })),
    'my_theme_precmd() { print theme-ran >> "$HOME/theme.log"; }')
  expect(run.ok, run.error).toBe(true)
  const events = run.spooledEvents!
  const start = events.find(row => row.command === assignment && row.subtype === 'command_start')!
  expect(events.find(row => row.command_id === start.command_id && row.subtype === 'command_boundary'))
    .toMatchObject({ reason: 'recovered-orphan', terminalId: start.terminalId })
  for (const line of commands.slice(1)) {
    const rows = events.filter(row => row.command === line)
    expect(rows.map(row => row.subtype)).toEqual(['command_start', 'command_end'])
    expect(rows[1]).toMatchObject({ terminalId: start.terminalId, command_id: rows[0].command_id, exit_code: 0 })
  }
  expect(events.find(row => row.command === commands[2] && row.subtype === 'command_end')?.stdout)
    .toBe('second-after-theme\n')
  expect(events.find(row => row.command === commands[3] && row.subtype === 'command_end')?.stdout)
    .toBe('theme-ran\ntheme-ran\ntheme-ran\n')
}, 60_000)

// #849: one pty serves a shell whose stdout and stderr are the same terminal.
// When the operator has pointed one of them elsewhere, merging would bring it
// back onto the screen and into the record, so the relay declines the command:
// it runs on the shell's own descriptors, and the record says the capture did
// not happen (`not-captured`), not that it was a decision (`interactive`).
nestedPty('leaves a command alone when the shell\'s stderr is not its terminal, and says not-captured (#849)', async () => {
  const line = 'echo out-x; echo err-x >&2'
  const run = await runHookedShell(target!, 'zsh', [
    { line: 'exec 2>>"$HOME/err.log"', promptLevel: 1 },
    { line, promptLevel: 1 },
    { line: 'exec 2>&1', promptLevel: 1 },
    { line: 'cat "$HOME/err.log"', promptLevel: 1 }
  ])
  expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
  const shown = run.steps[1].output.split(/\r?\n/)
  expect(shown).toContain('out-x')
  expect(shown, 'stderr came back onto the screen').not.toContain('err-x')
  expect(run.steps[3].output.split(/\r?\n/), 'stderr did not reach the file it was sent to').toContain('err-x')
  const end = run.spooledEvents!.find(row => row.command === line && row.subtype === 'command_end')!
  expect(end).toMatchObject({ completeness: 'metadata-only', output_disposition: 'not-captured' })
  expect(end).not.toHaveProperty('stdout')
}, 60_000)
