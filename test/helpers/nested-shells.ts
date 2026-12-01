import { expect } from 'vitest'
import { hookPath, runZsh, type ShellTarget, type ZshCommand } from './zsh-pty'

type Shell = 'bash' | 'zsh'

export async function expectNestedShells(target: ShellTarget, shells: [Shell, Shell, Shell]) {
  const launch = (shell: Shell) => shell === 'bash' ? 'bash --noprofile --rcfile "$HOME/.bashrc"' : 'zsh -d'
  const commands: ZshCommand[] = []
  const recorded: { line: string; level: number; output?: string; exitCode?: number }[] = []
  const type = (line: string, promptLevel: number) => commands.push({ line, promptLevel })
  const checks = (level: number, suffix = '') => {
    for (const [line, output] of [
      [`echo level-${level}${suffix}`, `level-${level}${suffix}`],
      [`printf '%s\\n' pipe-${level}${suffix} | cat`, `pipe-${level}${suffix}`]
    ]) {
      type(line, level)
      recorded.push({ line, level, output })
      if (line.startsWith('echo')) {
        // The terminal is this level's: a job it starts is the foreground one,
        // a Ctrl-C reaches that job, and the prompt that comes back is this
        // level's. The interrupt waits until the job IS the foreground group,
        // so nothing here depends on timing.
        //
        // Not a Ctrl-C at an idle prompt, which is what this used to send. On
        // CI's Linux runners (bash 5.3.9, zsh 5.9) a nested shell with NO
        // adapter loaded ignored one until the next key in two samples of
        // three, with the terminal's modes and foreground group as they
        // should be: that step was measuring the runner's line editors.
        commands.push({ line: `sleep 3${level}`, until: `sleep 3${level}` })
        commands.push({ foreground: 'sleep' })
        commands.push({ raw: '\x03', promptLevel: level })
      }
    }
  }
  checks(1)
  for (const [line, output] of [
    ["bash -c 'echo noninteractive-bash-c'", 'noninteractive-bash-c'],
    ["zsh -c 'echo noninteractive-zsh-c'", 'noninteractive-zsh-c'],
    ['sh "$HOME/sh-script"', 'noninteractive-sh-script'],
    ['bash "$HOME/bash-script"', 'noninteractive-bash-script'],
    ["echo 'echo noninteractive-pipe' | bash", 'noninteractive-pipe'],
    ["bash <<<'echo noninteractive-here-string'", 'noninteractive-here-string']
  ]) {
    type(line, 1)
    recorded.push({ line, level: 1, output })
  }
  type(launch(shells[1]), 2)
  recorded.push({ line: launch(shells[1]), level: 1, exitCode: 23 })
  checks(2)
  type(launch(shells[2]), 3)
  recorded.push({ line: launch(shells[2]), level: 2, exitCode: 37 })
  checks(3)
  type('exit 37', 2)
  checks(2, '-returned')
  type('exit 23', 1)
  checks(1, '-returned')

  // The project identity keeps the relay active. No server is needed to
  // assert the exact event payloads waiting in the spool.
  const run = await runZsh(target, {
    shellKind: shells[0],
    nestedShells: true,
    rc: [
      `printf '%s\\n' 'echo noninteractive-sh-script' > "$HOME/sh-script"`,
      `printf '%s\\n' 'echo noninteractive-bash-script' > "$HOME/bash-script"`,
      'if [ -n "$BASH_VERSION" ]; then',
      `  source '${hookPath(target, 'shell-bash-hook.sh')}'`,
      'else',
      `  source '${hookPath(target, 'shell-zsh-hook.zsh')}'`,
      'fi'
    ].join('\n'),
    commands,
    redlog: { port: 1, token: 'nested-853' },
    env: { BASH_SILENCE_DEPRECATION_WARNING: '1' },
    timeoutSeconds: 8,
    totalTimeoutSeconds: 90
  })
  expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
  const events = run.spooledEvents!
  const sessions = new Map<number, unknown>()
  for (const { line, level, output } of recorded.filter(entry => entry.output !== undefined)) {
    const rows = events.filter(event => event.command === line)
    expect(rows.map(row => row.subtype), line).toEqual(['command_start', 'command_end'])
    const [start, end] = rows
    expect(start.terminalId).toEqual(expect.any(String))
    if (!sessions.has(level)) sessions.set(level, start.terminalId)
    expect(start.terminalId).toBe(sessions.get(level))
    expect(end).toMatchObject({ terminalId: start.terminalId, command_id: start.command_id, exit_code: 0 })
    expect(start.shell).toBe(shells[level - 1])
    expect(run.steps.find(step => step.command === line)?.output.split('\n')).toContain(output)
    expect(end.stdout).toBe(`${output}\n`)
    const withOutput = events.filter(event =>
      [event.stdout, event.stderr, event.text].some(body => typeof body === 'string' && body.split('\n').includes(output!)))
    expect(withOutput).toEqual([end])
  }
  expect(new Set(sessions.values()).size).toBe(3)
  for (const { line, level, exitCode } of recorded.filter(entry => entry.exitCode !== undefined)) {
    const rows = events.filter(event => event.command === line && event.terminalId === sessions.get(level))
    expect(rows.map(row => row.subtype), line).toEqual(['command_start', 'command_end'])
    const [start, end] = rows
    const childRows = events.filter(event => event.command === `echo level-${level + 1}`)
    expect(events.indexOf(start)).toBeLessThan(events.indexOf(childRows[0]))
    expect(events.indexOf(end)).toBeGreaterThan(events.indexOf(childRows[1]))
    expect(start.class).toBe('native')
    expect(end).toMatchObject({
      command_id: start.command_id, exit_code: exitCode,
      completeness: 'metadata-only', output_disposition: 'interactive'
    })
    expect(end.stdout).toBeUndefined()
    expect(end.stderr).toBeUndefined()
  }
}


export function runHookedShell(
  target: ShellTarget, shell: Shell, commands: ZshCommand[], extraRc = '', interpreter?: string
) {
  return runZsh(target, {
    shellKind: shell,
    shell: interpreter,
    nestedShells: true,
    rc: [
      'export SHELL="$(command -v ' + shell + ')"',
      // Check stdout before the hook can divert it. tty alone reads stdin,
      // which stayed on the real terminal even when exec inherited a relay.
      'printf "startup stdout="; tty <&1',
      'if [ -n "$BASH_VERSION" ]; then',
      `  source '${hookPath(target, 'shell-bash-hook.sh')}'`,
      'else',
      `  source '${hookPath(target, 'shell-zsh-hook.zsh')}'`,
      'fi',
      extraRc
    ].join('\n'),
    commands,
    redlog: { port: 1, token: 'exec-854' },
    env: { BASH_SILENCE_DEPRECATION_WARNING: '1' },
    timeoutSeconds: 12
  })
}

export async function expectExecShell(target: ShellTarget, shell: Shell, line: string, interpreter?: string) {
  const run = await runHookedShell(target, shell, [
    { line: 'tty', promptLevel: 1 },
    { line, promptLevel: 2 },
    { line: 'echo after-replacement', promptLevel: 2 },
    { line: 'tty', promptLevel: 2 }
  ], '', interpreter)
  expect(run.ok, `${run.error}\n${run.transcript}`).toBe(true)
  const events = run.spooledEvents!
  const originalTty = events.find(row => row.command === 'tty' && row.subtype === 'command_end')!
  const tty = String(originalTty.stdout).trim()
  expect(tty).toMatch(/^\/dev\//)
  // A whole line, so `/dev/pts/1` is not found in `/dev/pts/10`; by lines and
  // not by a trailing newline, which is only there when the shell prints
  // something more before its prompt (bash 3.2 on macOS does, 5.3 does not).
  expect(run.steps[1].output.split(/\r?\n/)).toContain(`startup stdout=${tty}`)
  const start = events.find(row => row.command === line && row.subtype === 'command_start')!
  expect(start).toMatchObject({ class: 'native', terminalId: originalTty.terminalId })
  const rows = events.filter(row => row.command_id === start.command_id)
  expect(rows.map(row => row.subtype), line).toEqual(['command_start', 'command_boundary'])
  expect(rows[1]).toMatchObject({ reason: 'shell-exited', terminalId: start.terminalId })
  expect(rows[1]).not.toHaveProperty('exit_code')

  const child = events.filter(row => row.command === 'echo after-replacement')
  expect(child.map(row => row.subtype)).toEqual(['command_start', 'command_end'])
  expect(child[0].terminalId).not.toBe(start.terminalId)
  expect(child[1]).toMatchObject({
    terminalId: child[0].terminalId, command_id: child[0].command_id, exit_code: 0, stdout: 'after-replacement\n'
  })
  expect(events.filter(row => [row.stdout, row.stderr, row.text].some(body =>
    typeof body === 'string' && body.split('\n').includes('after-replacement')
  ))).toEqual([child[1]])
  expect(events.filter(row => row.command === 'tty' && row.subtype === 'command_end').at(-1))
    .toMatchObject({ terminalId: child[0].terminalId, stdout: originalTty.stdout })
}
