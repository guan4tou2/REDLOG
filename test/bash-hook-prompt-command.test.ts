import { describe, expect, it } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { bashCanChainDebugTrap } from './helpers/bash-trap-chain'
import { requires } from './helpers/requires'

// The bash adapter recorded the operator's PROMPT_COMMAND instead of what they
// typed, and dropped every real command behind it. Run a real interactive bash.
const HOOK = path.resolve(__dirname, '../hooks/shell-bash-hook.sh')

// Sourcing the hook defines the real sender; this replaces it, so that a case
// which sources again has to say so.
const STUB = '_redlog_send_event() { echo "EVENT $1 [$2] X$3X" >&2; }'

// `before` runs ahead of the hook, in the operator's rc: where another tool's
// DEBUG trap or an array PROMPT_COMMAND would already be set. Returns stderr so
// a case can read what the operator's own hooks printed beside the events.
function runRaw(promptCommand: string | null, commands: string[], before: string[] = []): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bash-'))
  try {
    const script = [
      `HISTFILE=${dir}/hist`,
      promptCommand === null ? '' : `PROMPT_COMMAND='${promptCommand}'`,
      ...before,
      `source ${HOOK} 2>/dev/null`,
      STUB,
      ...commands,
      'exit'
    ].join('\n')
    const r = spawnSync('bash', ['--norc', '-i'], { input: script, env: { ...process.env, HOME: path.join(dir, 'home') }, encoding: 'utf8' })
    return r.stderr
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

function run(promptCommand: string | null, commands: string[], before: string[] = []): Array<[string, string]> {
  // Interactive bash puts its prompt before our marker on the same line.
  return [...runRaw(promptCommand, commands, before).matchAll(/EVENT (\w+) \[([^\]]*)\]/g)]
    .map((m) => [m[1], m[2]] as [string, string]).filter(([, c]) => c !== 'exit')
}

/**
 * What a marker printed by the operator's own hook said, in order. Interactive
 * bash echoes each line it reads, so the trap definition itself shows up once
 * with its `$` unexpanded; a real marker never has one.
 */
const marks = (stderr: string, tag: string): string[] =>
  [...stderr.matchAll(new RegExp(`${tag}<([^>]*)>`, 'g'))].map((m) => m[1]).filter((m) => !m.includes('$'))

/**
 * How each command's `command_end` described its output. A command the trap
 * saw is `interactive` here (nothing relays it); one the trap missed is still
 * recorded, from history at the next prompt, as `not-captured`: the line and
 * its status, none of what it printed. That fallback is why a lost trap does
 * not show up as a missing command, so it is what these cases look at.
 */
const dispositions = (stderr: string): Array<[string, string]> =>
  [...stderr.matchAll(/EVENT command_end \[([^\]]*)\] X.*?"output_disposition":"([\w-]+)"/g)]
    .map((m) => [m[1], m[2]] as [string, string]).filter(([c]) => c !== 'exit')

const [bashMajor, bashMinor] = (() => {
  if (process.platform === 'win32') return [0, 0]
  const v = spawnSync('bash', ['-c', 'echo ${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}'], { encoding: 'utf8' }).stdout.trim().split(' ')
  return [Number(v[0]), Number(v[1])]
})()

describe.skipIf(process.platform === 'win32')('bash adapter with an existing PROMPT_COMMAND', () => {
  const typed = ['echo one', 'pwd', 'echo three']
  const starts = (ev: Array<[string, string]>): string[] => ev.filter(([k]) => k === 'command_start').map(([, c]) => c)
  const ends = (ev: Array<[string, string]>): string[] => ev.filter(([k]) => k === 'command_end').map(([, c]) => c)

  it.each([
    ['one command', 'history -a'],
    ['a function', 'myprecmd() { :; }; myprecmd'],
    ['a trailing semicolon', 'history -a;'],
    ['several commands', 'history -a; true; :']
  ])('records what was typed, not the prompt command: %s', (_n, pc) => {
    const ev = run(pc, typed)
    expect(starts(ev)).toEqual(typed)
    expect(ends(ev)).toEqual(typed)
  })

  it('does not record the hook itself on an empty Enter or a bare definition', () => {
    const ev = run('history -a', ['', 'f() { :; }', '', ...typed])
    expect(starts(ev)).toEqual(typed)
    expect(JSON.stringify(ev)).not.toContain('_redlog_')
  })

  it('still works with no PROMPT_COMMAND, and does not record the hook itself', () => {
    const ev = run(null, typed)
    expect(starts(ev)).toEqual(typed)
    expect(JSON.stringify(ev)).not.toContain('_redlog_')
  })
})

// #878. Kali's stock ~/.bashrc sets `PROMPT_COMMAND="PROMPT_COMMAND=echo"`: the
// first prompt prints no blank line and every later one does. The hook wraps
// that value, so the first prompt ran the hook's own pieces and then replaced
// the whole prompt command with `echo`. One `command_start`, never an end, and
// every later command dropped behind it, in a shell that said it was recording.
//
// From an rc file, unlike the cases above: there every line of the script is
// followed by a prompt, so a prompt command that replaces itself has already
// done so by the time the hook is sourced. In an rc both are in place before
// the first prompt, which is the only arrangement that shows the fault.
function runRc(rc: string[], commands: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bash-'))
  try {
    const rcFile = path.join(dir, 'rc')
    fs.writeFileSync(rcFile, [`HISTFILE=${dir}/hist`, ...rc, `source ${HOOK} 2>/dev/null`, STUB, ''].join('\n'))
    const r = spawnSync('bash', ['--rcfile', rcFile, '-i'], {
      input: [...commands, 'exit'].join('\n'), env: { ...process.env, HOME: path.join(dir, 'home') }, encoding: 'utf8'
    })
    return r.stderr
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

// As `runRc`, with lines after the hook as well: what a tool loaded later in
// the same rc does to the prompt command.
function runRcAround(before: string[], after: string[], commands: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bash-'))
  try {
    const rcFile = path.join(dir, 'rc')
    fs.writeFileSync(rcFile, [`HISTFILE=${dir}/hist`, ...before, `source ${HOOK} 2>/dev/null`, STUB, ...after, ''].join('\n'))
    const r = spawnSync('bash', ['--rcfile', rcFile, '-i'], {
      input: [...commands, 'exit'].join('\n'), env: { ...process.env, HOME: path.join(dir, 'home') }, encoding: 'utf8'
    })
    return r.stderr
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

// An rc file sourced by an interactive bash, with POSIX paths in both: the
// requirement is the platform's shell model, not a binary called `bash`, which
// Git Bash also answers to on Windows.
requires('posix-shell').describe('bash adapter with a prompt command that assigns PROMPT_COMMAND', () => {
  const typed = ['echo one', 'pwd', 'echo three']
  // Typed last, twice, so two prompts apart: what the prompt command is by then.
  const SHOW = 'echo "PC<${PROMPT_COMMAND[*]//[^a-z_ ]/}>" >&2'
  const events = (stderr: string): Array<[string, string]> =>
    [...stderr.matchAll(/EVENT (\w+) \[([^\]]*)\]/g)].map((m) => [m[1], m[2]] as [string, string])
      .filter(([, c]) => typed.includes(c))
  const starts = (stderr: string): string[] => events(stderr).filter(([k]) => k === 'command_start').map(([, c]) => c)
  const ends = (stderr: string): string[] => events(stderr).filter(([k]) => k === 'command_end').map(([, c]) => c)
  const count = (text: string, needle: string): number => text.split(needle).length - 1
  // `$((1))` so an echoed definition is not mistaken for output (see `marks`).
  const NEWLINE = 'kali_newline() { echo "NL<$((1))>" >&2; }'

  it('keeps recording after the first prompt replaces it (Kali\'s NEWLINE_BEFORE_PROMPT)', () => {
    const out = runRc([NEWLINE, 'PROMPT_COMMAND="PROMPT_COMMAND=kali_newline"'], [...typed, SHOW, SHOW])
    expect(starts(out)).toEqual(typed)
    expect(ends(out)).toEqual(typed)
    // Seen by the trap and ended at the prompt, not rebuilt from history.
    expect(dispositions(out).filter(([c]) => typed.includes(c))).toEqual(typed.map((c) => [c, 'interactive']))
    // The operator's replacement is what runs from the second prompt on.
    expect(marks(out, 'NL').length).toBeGreaterThanOrEqual(typed.length)
    const shown = marks(out, 'PC')
    expect(shown).toHaveLength(2)
    expect(count(shown[0], '_redlog_prompt_command')).toBe(1)
    expect(count(shown[0], 'kali_newline')).toBe(1)
    expect(shown[1]).toBe(shown[0])
  })

  it('wraps again, without growing, when it is replaced at every prompt', () => {
    const out = runRc(['again() { PROMPT_COMMAND=again; }', 'PROMPT_COMMAND=again'], [...typed, SHOW, SHOW])
    expect(starts(out)).toEqual(typed)
    expect(ends(out)).toEqual(typed)
    const shown = marks(out, 'PC')
    expect(shown).toHaveLength(2)
    expect(count(shown[0], '_redlog_arm')).toBe(1)
    expect(shown[1]).toBe(shown[0])
  })

  it('keeps recording, and records nothing of its own, when the prompt command unsets PROMPT_COMMAND', () => {
    const out = runRc(["PROMPT_COMMAND='unset PROMPT_COMMAND'"], typed)
    expect(starts(out)).toEqual(typed)
    expect(ends(out)).toEqual(typed)
    expect(out.split('\n').filter((l) => l.startsWith('EVENT')).join('\n')).not.toContain('_redlog_')
  })

  // On an array the same assignment replaces element 0 alone, which is the
  // hook's own, and leaves the element that made it. Skipped before 5.1 for
  // the reason the array cases at the end of this file are: such a bash runs
  // element 0 as a string, so there is no array prompt command to wrap.
  it.skipIf(bashMajor < 5 || (bashMajor === 5 && bashMinor < 1))(`does the same for an array, and the array does not grow (bash ${bashMajor}.${bashMinor}; arrays are not prompt commands before 5.1)`, () => {
    const out = runRc([NEWLINE, `PROMPT_COMMAND=('PROMPT_COMMAND=kali_newline' ':')`], [...typed, SHOW, SHOW])
    expect(starts(out)).toEqual(typed)
    expect(ends(out)).toEqual(typed)
    expect(marks(out, 'NL').length).toBeGreaterThanOrEqual(typed.length)
    const shown = marks(out, 'PC')
    expect(shown).toHaveLength(2)
    expect(count(shown[0], '_redlog_prompt_command')).toBe(1)
    expect(count(shown[0], 'kali_newline')).toBe(1)
    expect(shown[1]).toBe(shown[0])
  })
})

// #36, found in review of #63 and left open there. A tool loaded after the
// hook that puts its own piece in FRONT of the prompt command
// (`PROMPT_COMMAND="x;$PROMPT_COMMAND"`, bash-preexec's install, many rc
// snippets) still leaves `_redlog_prompt_command` in it, so `_redlog_arm` saw
// nothing to repair. That piece then ran first at every prompt: the hook read
// its `$?` as the line's, so `false` was recorded as 0, and while the trap was
// still armed the piece itself was recorded as a line the operator typed, with
// the real line after it dropped behind it.
requires('posix-shell').describe('bash adapter when a prompt command is put in front of the hook\'s', () => {
  const typed = ['false', '(exit 3)', 'true', 'echo four']
  const want = [['false', '1'], ['(exit 3)', '3'], ['true', '0'], ['echo four', '0']]
  const SHOW = 'echo "PC<${PROMPT_COMMAND[*]//[^a-z_ ]/}>" >&2'
  // Each end's command and status, among the lines typed.
  const ended = (stderr: string): string[][] =>
    [...stderr.matchAll(/EVENT command_end \[([^\]]*)\] X.*?"exit_code":(\d+)/g)]
      .map((m) => [m[1], m[2]]).filter(([c]) => c !== 'exit' && !c.includes('PC<'))
  const startsOf = (stderr: string): string[] =>
    [...stderr.matchAll(/EVENT command_start \[([^\]]*)\]/g)].map((m) => m[1]).filter((c) => c !== 'exit' && !c.includes('PC<'))
  const count = (text: string, needle: string): number => text.split(needle).length - 1
  // The operator's piece reports the status it was handed, so a case can see
  // that putting the hook first does not take the line's `$?` from it.
  const PRECMD = 'myprecmd() { local s=$?; echo "ST<$((s))>" >&2; return $s; }'

  it('records each typed line with its own status, and not the prepended piece', () => {
    const out = runRcAround([PRECMD], ['PROMPT_COMMAND="myprecmd;$PROMPT_COMMAND"'], [...typed, SHOW, SHOW])
    expect(startsOf(out)).toEqual(typed)
    expect(ended(out)).toEqual(want)
    // The piece still runs at every prompt and is still handed the line's status.
    expect(marks(out, 'ST').slice(1, 1 + typed.length)).toEqual(['1', '3', '0', '0'])
    // The hook is first again, once, and stays so.
    const shown = marks(out, 'PC')
    expect(shown).toHaveLength(2)
    expect(shown[0].startsWith('_redlog_prompt_command')).toBe(true)
    expect(count(shown[0], '_redlog_prompt_command')).toBe(1)
    expect(count(shown[0], 'myprecmd')).toBe(1)
    expect(shown[1]).toBe(shown[0])
  })

  // The everyday rc line. On main before this every line typed was dropped and
  // `history -a` was recorded at every prompt in its place.
  it('records each typed line, and never the appended piece, when a piece is put behind the hook\'s', () => {
    const out = runRcAround([], ['PROMPT_COMMAND="$PROMPT_COMMAND; history -a"'], [...typed, SHOW, SHOW])
    expect(startsOf(out)).toEqual(typed)
    expect(ended(out)).toEqual(want)
    expect(out).not.toContain('[history -a]')
    const shown = marks(out, 'PC')
    expect(shown).toHaveLength(2)
    expect(shown[0].startsWith('_redlog_prompt_command')).toBe(true)
    expect(shown[0].endsWith('_redlog_arm')).toBe(true)
    expect(count(shown[0], 'history')).toBe(1)
    expect(shown[1]).toBe(shown[0])
  })

  // Both at once (#36): Kali's line replaces the value while the prompt runs, so
  // the piece behind the hook's was no longer there to be seen when it armed.
  // `history -a` was recorded in place of the first line typed, with its status.
  it('records each typed line when Kali\'s rc also has a piece put behind the hook\'s', () => {
    const out = runRcAround(['PROMPT_COMMAND="PROMPT_COMMAND=echo"'], ['PROMPT_COMMAND="$PROMPT_COMMAND; history -a"'], ['false', '(exit 3)', 'echo ok'])
    const ends = [...out.matchAll(/EVENT command_end \[([^\]]*)\] X.*?"exit_code":(\d+)/g)].map((m) => [m[1], Number(m[2])])
    expect(ends.filter(([c]) => c !== 'exit')).toEqual([['false', 1], ['(exit 3)', 3], ['echo ok', 0]])
    expect(out).not.toContain('[history -a]')
  })

  it('does the same for a piece joined with a newline, as bash-preexec writes it', () => {
    const out = runRcAround([PRECMD], [`PROMPT_COMMAND="myprecmd"$'\\n'"$PROMPT_COMMAND"$'\\n'":"`], typed)
    expect(startsOf(out)).toEqual(typed)
    expect(ended(out)).toEqual(want)
  })

  it.skipIf(bashMajor < 5 || (bashMajor === 5 && bashMinor < 1))(`does the same for an array (bash ${bashMajor}.${bashMinor}; arrays are not prompt commands before 5.1)`, () => {
    const out = runRcAround([PRECMD, 'PROMPT_COMMAND=(:)'], ['PROMPT_COMMAND=(myprecmd "${PROMPT_COMMAND[@]}")'], [...typed, SHOW, SHOW])
    expect(startsOf(out)).toEqual(typed)
    expect(ended(out)).toEqual(want)
    const shown = marks(out, 'PC')
    expect(shown).toHaveLength(2)
    expect(shown[0].startsWith('_redlog_prompt_command')).toBe(true)
    expect(count(shown[0], 'myprecmd')).toBe(1)
    expect(shown[1]).toBe(shown[0])
  })
})

// #878, the other half. PROMPT_COMMAND replaced outside a prompt — typed, or
// assigned by a script the operator sourced — leaves nothing of the hook's at
// any later prompt, so `_redlog_arm` cannot put it back. The line that did it
// got its `command_start` and never an end, and every later line was dropped
// behind it. The DEBUG trap puts the hook back the moment it sees the value
// without it. A line whose result was not seen is closed with a boundary (no
// status, no duration; ruling 55, docs/records/2026-12-10).
//
// Through stdin, like the first block: every line is followed by a prompt,
// which is what "outside a prompt" needs.
requires('posix-shell').describe('bash adapter when PROMPT_COMMAND is replaced outside a prompt', () => {
  const NOTICE = '[redlog] PROMPT_COMMAND was replaced'
  const SHOW = 'echo "PC<${PROMPT_COMMAND[*]//[^a-z_ ]/}>" >&2'
  type Row = { kind: string; command: string; id: string; reason: string; exit: string }
  // Every event in order, with the command id, a boundary's reason and an
  // end's status.
  const rows = (stderr: string): Row[] =>
    [...stderr.matchAll(/EVENT (\w+) \[([^\]]*)\] X(.*?)X\n/g)].map((m) => ({
      kind: m[1], command: m[2],
      id: /"command_id":"([^"]+)"/.exec(m[3])?.[1] ?? '',
      reason: /"reason":"([^"]+)"/.exec(m[3])?.[1] ?? '',
      exit: /"exit_code":(\d+)/.exec(m[3])?.[1] ?? ''
    })).filter((r) => r.command !== 'exit' && !r.command.includes('PC<'))
  const shape = (stderr: string): string[] => rows(stderr).map((r) => `${r.kind}:${r.command}`)
  const count = (text: string, needle: string): number => text.split(needle).length - 1
  // A history file that is full, as a long-used shell's is: reloading it
  // renumbers, which is what a check on history numbers has to survive.
  const FULL = ['HISTSIZE=50; HISTFILESIZE=50', 'seq -f "old-line-%g" 1 50 > "$HISTFILE"', 'history -r']
  // The shared-history idiom, and a piece bash prints back differently from
  // how it was written (`2>/dev/null` reads `2> /dev/null` in $BASH_COMMAND).
  const SHARED = `PROMPT_COMMAND='history -a; history -c; history -r; printf "%s" "$PWD" 2>/dev/null'`

  it('closes the line that replaced it with a boundary, records the next line in full, and says so once', () => {
    const out = runRaw(null, ['echo one', "PROMPT_COMMAND='history -a'", 'pwd', 'unset PROMPT_COMMAND', 'echo three', SHOW, SHOW])
    expect(shape(out)).toEqual([
      'command_start:echo one', 'command_end:echo one',
      "command_start:PROMPT_COMMAND='history -a'", 'command_boundary:',
      'command_start:pwd', 'command_end:pwd',
      'command_start:unset PROMPT_COMMAND', 'command_boundary:',
      'command_start:echo three', 'command_end:echo three'
    ])
    const all = rows(out)
    const boundaries = all.filter((r) => r.kind === 'command_boundary')
    // Each boundary names the line it closes, and says why there is no result.
    expect(boundaries.map((r) => r.id)).toEqual([
      all.find((r) => r.command.startsWith('PROMPT_COMMAND='))?.id, all.find((r) => r.command.startsWith('unset'))?.id
    ])
    expect(boundaries.every((r) => r.id !== '' && r.reason === 'prompt-command-replaced' && r.exit === '')).toBe(true)
    expect(count(out, NOTICE)).toBe(1)
    // The hook is back, once, and stays.
    const shown = marks(out, 'PC')
    expect(shown).toHaveLength(2)
    expect(count(shown[0], '_redlog_prompt_command')).toBe(1)
    expect(shown[1]).toBe(shown[0])
  })

  it('ends the line as usual, with its status, when the value was replaced part-way through it', () => {
    const first = "PROMPT_COMMAND='history -a; true'; echo same; false"
    const out = runRaw(null, [first, 'pwd', SHOW])
    expect(shape(out)).toEqual([`command_start:${first}`, `command_end:${first}`, 'command_start:pwd', 'command_end:pwd'])
    // The line's own status, not the prompt command's `true`.
    expect(rows(out).find((r) => r.kind === 'command_end')?.exit).toBe('1')
    expect(count(out, NOTICE)).toBe(0)
    // The operator's value is kept, inside the hook's.
    expect(marks(out, 'PC')[0]).toContain('history a true')
  })

  it('closes a line whose sourced script replaced it: the trap does not follow into the file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bash-src-'))
    try {
      const sourced = path.join(dir, 'env.sh')
      fs.writeFileSync(sourced, "PROMPT_COMMAND='history -a; true'\necho in-script\nfalse\n")
      const out = runRaw(null, [`source ${sourced}`, 'pwd', 'echo three', SHOW])
      expect(shape(out)).toEqual([
        `command_start:source ${sourced}`, 'command_boundary:',
        'command_start:pwd', 'command_end:pwd', 'command_start:echo three', 'command_end:echo three'
      ])
      // Nothing the script ran, and nothing of the new prompt command.
      expect(marks(out, 'PC')[0]).toContain('history a true')
      expect(count(out, NOTICE)).toBe(1)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('closes it at the next prompt when no line follows, and never records a piece of the new prompt command', () => {
    const typed = ['echo one', SHARED, 'pwd', 'echo three']
    // An empty Enter after the replacement: the prompt it brings is REDLOG's.
    const out = runRaw(null, ['echo one', SHARED, '', '', 'pwd', 'echo three'], FULL)
    expect(shape(out)).toEqual([
      'command_start:echo one', 'command_end:echo one',
      `command_start:${SHARED}`, 'command_boundary:',
      'command_start:pwd', 'command_end:pwd',
      'command_start:echo three', 'command_end:echo three'
    ])
    // No empty Enter, and history renumbered by the new prompt command: the
    // next line cannot be told from the one in flight and is not recorded.
    // What must hold is that nothing else is recorded in its place.
    const direct = runRaw(null, typed, FULL)
    expect(rows(direct).filter((r) => r.kind !== 'command_boundary' && !typed.includes(r.command))).toEqual([])
    expect(rows(direct).filter((r) => r.kind === 'command_boundary')).toHaveLength(1)
    expect(shape(direct).slice(-2)).toEqual(['command_start:echo three', 'command_end:echo three'])
    // With numbers that stay put the same input loses nothing.
    const steady = runRaw(null, typed, ['seq -f "old-line-%g" 1 5 > "$HISTFILE"', 'history -r'])
    expect(shape(steady)).toEqual([
      'command_start:echo one', 'command_end:echo one',
      `command_start:${SHARED}`, 'command_boundary:',
      'command_start:pwd', 'command_end:pwd',
      'command_start:echo three', 'command_end:echo three'
    ])
  })

  it('does not end a loop from inside it when a reloaded history file looks like a new line', () => {
    // The loop replaces the prompt command and reloads a history file that is
    // one line longer than its own number, ending in a line that holds the
    // next command's first word: another terminal's `echo`, exactly where a
    // newly typed line would be. The entry before it is not the loop.
    const out = runRaw(null, [
      // No `]` in it: the helper above reads a command up to the first one.
      'for i in 1; do PROMPT_COMMAND=:; set -- $(history 1); seq -f "echo other-%g" 1 $(($1 + 1)) > "$HISTFILE"; history -c; history -r',
      'echo "IN<$((1))>" >&2; done',
      'pwd'
    ])
    const all = rows(out)
    expect(all.map((r) => r.kind)).toEqual(['command_start', 'command_boundary', 'command_start', 'command_end'])
    expect(all[0].command.startsWith('for i in 1; do PROMPT_COMMAND=:')).toBe(true)
    expect(all[1].id).toBe(all[0].id)
    expect(all.slice(2).map((r) => r.command)).toEqual(['pwd', 'pwd'])
    // Nothing from the file is recorded as typed here.
    expect(out).not.toContain('[echo other-')
    // Closed at the prompt after the loop, not while it ran.
    expect(marks(out, 'IN')).toEqual(['1'])
    expect(out.lastIndexOf('IN<1>')).toBeLessThan(out.indexOf('EVENT command_boundary'))
  })

  it('leaves the shell as it was under the operator\'s set -u, set -e and set -T', () => {
    const strict = runRaw(null, ['set -u', 'unset PROMPT_COMMAND', 'echo two', 'for i in 1 2 3; do :; done', 'echo three'])
    expect(strict).not.toContain('unbound variable')
    expect(shape(strict).filter((r) => r.includes('echo'))).toEqual([
      'command_start:echo two', 'command_end:echo two', 'command_start:echo three', 'command_end:echo three'
    ])
    // A failing status out of the trap ends a shell under `set -e`: this one
    // has to reach its last line.
    const errexit = runRaw(null, ['set -e', "PROMPT_COMMAND='history -a'", 'echo next', 'false || true', 'echo last'])
    expect(shape(errexit).slice(-2)).toEqual(['command_start:echo last', 'command_end:echo last'])
    // Under `set -T` the trap fires a second time as the prompt function is
    // entered, with another line number. Taken for the prompt's, it made the
    // prompt after `false` look like the first one after `unset`, and `unset`
    // was ended with the status of `false`. History is off so that the line
    // is closed at a prompt, which is the path that reads the number.
    const functrace = runRaw(null, ['set -T', 'set +o history', 'unset PROMPT_COMMAND', '', '', '', 'false', 'echo after'])
    const closed = rows(functrace).filter((r) => r.command === '' || r.command.startsWith('unset'))
    expect(closed.map((r) => `${r.kind}:${r.exit}`)).toEqual(['command_start:', 'command_boundary:'])
    expect(shape(functrace).slice(-2)).toEqual(['command_start:echo after', 'command_end:echo after'])
  })

  it('reads history once per line while it waits, not once per simple command', () => {
    // `HT` each time the hook reads history. The loop runs directly behind
    // the replacement and history is off, so no line after it is recognised:
    // the whole loop is spent waiting (measured without the per-line note:
    // 400 reads here, and five seconds for 500 iterations).
    const COUNTED = 'eval "$(declare -f _redlog_history_tail | sed "1s/.*/_redlog_ht ()/")"; _redlog_history_tail() { echo "HT<$((1))>" >&2; _redlog_ht "$1"; }'
    const out = runRaw(null, [COUNTED, 'set +o history; PROMPT_COMMAND="history -a"', 'for i in $(seq 200); do true; done', 'echo after'])
    expect(marks(out, 'HT').length).toBeLessThan(12)
    expect(rows(out).filter((r) => r.kind === 'command_boundary')).toHaveLength(1)
    expect(shape(out).slice(-2)).toEqual(['command_start:echo after', 'command_end:echo after'])
  })

  it('gives the terminal back when the line in flight was being relayed, and only puts the hook back while recording is stopped', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bash-relay-'))
    try {
      const relay = path.join(dir, 'relay')
      fs.mkdirSync(relay)
      // What the relay writes beside `pts`; this step does not start a relay.
      for (const name of ['PAGER', 'GIT_PAGER', 'MANPAGER', 'SYSTEMD_PAGER']) fs.writeFileSync(path.join(relay, `pager-${name}`), '', { mode: 0o700 })
      // The state a relayed line leaves for the prompt to undo: descriptors
      // 8 and 9 holding the terminal, the pagers swapped to the relay's
      // scripts, the relay directory.
      const diverted = `exec 8>&1 9>&2; _redlog_pagers_off ${relay}; echo "DIV<$PAGER|$GIT_PAGER>" >&2; _REDLOG_RELAY_DIR=${relay}; PROMPT_COMMAND=:`
      const CHECK = `echo "CHK<pager=$PAGER fd8=$( { : >&8; } 2>/dev/null && echo open || echo closed) relay=\${_REDLOG_RELAY_DIR:-none}>" >&2`
      const out = runRaw(null, ['export PAGER=less', diverted, CHECK])
      expect(marks(out, 'DIV')).toEqual([`${relay}/pager-PAGER|${relay}/pager-GIT_PAGER`])
      expect(marks(out, 'CHK')).toEqual(['pager=less fd8=closed relay=none'])
      expect(fs.existsSync(relay)).toBe(false)
      expect(rows(out).filter((r) => r.kind === 'command_boundary')).toHaveLength(1)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }

    // Stopped: no line is in flight, so there is nothing to close or to say.
    const stopped = runRaw(null, [
      '_redlog_is_recording() { [[ -z "$STOPPED" ]]; }', 'echo one', 'STOPPED=1', 'PROMPT_COMMAND=:', 'pwd', SHOW, 'STOPPED=', 'echo back'
    ])
    expect(rows(stopped).filter((r) => r.kind === 'command_boundary')).toEqual([])
    expect(count(stopped, NOTICE)).toBe(0)
    expect(count(marks(stopped, 'PC')[0] ?? '', '_redlog_prompt_command')).toBe(1)
    expect(shape(stopped).slice(-2)).toEqual(['command_start:echo back', 'command_end:echo back'])
    expect(shape(stopped)).not.toContain('command_start:pwd')
  })
})

// The hook used to replace whatever DEBUG trap the shell had: bash-preexec,
// starship's bash init and atuin all live there, and lost their hook without a
// word. The operator's trap keeps running, first, and the record is unchanged.
describe.skipIf(process.platform === 'win32')('bash adapter with another tool\'s DEBUG trap', () => {
  const typed = ['echo one', 'pwd', 'echo three']
  const starts = (ev: Array<[string, string]>): string[] => ev.filter(([k]) => k === 'command_start').map(([, c]) => c)
  const ends = (ev: Array<[string, string]>): string[] => ev.filter(([k]) => k === 'command_end').map(([, c]) => c)
  // `<>` rather than `[]`: the event regex above reads brackets.
  const THEIRS = `trap 'echo "THEIRS<$BASH_COMMAND>" >&2' DEBUG`

  const events = (stderr: string): Array<[string, string]> =>
    [...stderr.matchAll(/EVENT (\w+) \[([^\]]*)\]/g)].map((m) => [m[1], m[2]] as [string, string]).filter(([, c]) => c !== 'exit')

  // Chaining needs a bash that shows a DEBUG trap to the prompt command and
  // lets it set one over another. Where it does not, the hook installs its own
  // trap once and leaves the rest alone, and the cases below the chaining ones
  // are what hold there.
  const itChain = it.skipIf(!bashCanChainDebugTrap)

  itChain('runs the existing trap for each command, and records each command once', () => {
    const out = runRaw('history -a', typed, [THEIRS])
    const ev = events(out)
    expect(starts(ev)).toEqual(typed)
    expect(ends(ev)).toEqual(typed)
    const theirs = marks(out, 'THEIRS')
    for (const c of typed) expect(theirs.filter((t) => t === c), c).toHaveLength(1)
  })

  itChain('runs it with the status of the previous command, as it would without us', () => {
    const before = [`trap 'echo "THEIRS<rc=$? $BASH_COMMAND>" >&2' DEBUG`]
    const out = runRaw(null, ['false', 'echo after', 'sh -c "exit 7"', 'echo again'], before)
    const theirs = marks(out, 'THEIRS')
    expect(theirs).toContain('rc=1 echo after')
    expect(theirs).toContain('rc=7 echo again')
  })

  // The trap as the shell reports it. Not through a pipe or `$( )`: neither
  // sees a DEBUG trap.
  const SHOW = 'trap -p DEBUG >&2'
  const trapBody = (stderr: string): string => /trap -- '([\s\S]*?)' DEBUG/.exec(stderr)?.[1] ?? ''
  const count = (text: string, needle: string): number => text.split(needle).length - 1

  const bash32 = bashMajor === 3 && bashMinor === 2
  const ourTrap = (body: string): string => {
    if (bash32 && body.trimStart().startsWith('case ') && body.includes('_redlog_debug_trap 0 ')) {
      return '_redlog_debug_trap (guarded)'
    }
    return body
  }
  // Every bash passes the previous `$_` through as the trap's last argument.
  const alone = bash32 ? '_redlog_debug_trap (guarded)' : '_redlog_debug_trap 0 "DOLLAR_"'
  const chainedTrap = '_redlog_debug_trap "DOLLAR?" "DOLLAR_"'

  it('installs exactly its own trap when there was none, and records in full', () => {
    // `trap -p` shows the body as it is; the PLAN lines below print `$` as DOLLAR.
    expect(ourTrap(trapBody(runRaw(null, [SHOW]))).replace(/\$/g, 'DOLLAR')).toBe(alone)
    expect(dispositions(runRaw(null, typed))).toEqual(typed.map((c) => [c, 'interactive']))
  })

  // `_redlog_trap_plan` is what decides, from what the prompt command read, so
  // it is called directly: a bash that cannot show a `$( )` the trap cannot be
  // had on every machine this runs on, and its answers do not depend on one.
  it('plans from what it was shown, whatever bash it runs on', () => {
    // Quotes and dollar signs are made visible: `marks` drops what has a `$`.
    const define = 'plan() { _redlog_trap_plan "$1"; local n=${_REDLOG_TRAP_NEXT//\\$/DOLLAR}; n=${n//$\'\\n\'/|}; echo "PLAN<$n>" >&2; }'
    // One line, so that no prompt (which would plan too) comes between the calls.
    const calls = [
      'unset _REDLOG_TRAP_INSTALLED _REDLOG_TRAP_SEEN',
      'plan ""',                                      // nobody: install ours
      'plan ""',                                      // empty, and ours never seen: a blind bash, leave it
      `plan "trap -- '_redlog_debug_trap' DEBUG"`,    // ours seen: leave it; from now on empty means removed
      'plan ""',                                      // removed: install again
      `plan "trap -- '_redlog_debug_trap' DEBUG"`,
      `plan "trap -- 'echo it'\\\\''s' DEBUG"`,       // someone else's, quoted the way bash prints it
      `plan "trap -- 'echo a # c' DEBUG"`,            // a trailing comment must not swallow ours
      `plan "trap -- '' DEBUG"`                       // an ignored trap is not a hook to keep
    ].join('; ')
    expect(marks(runRaw(null, [define, calls]), 'PLAN').map(ourTrap)).toEqual([
      alone,
      '',
      '',
      alone,
      '',
      `echo it's|${chainedTrap}`,
      `echo a # c|${chainedTrap}`,
      alone
    ])
  })

  itChain('does not chain the hook to itself when it is loaded twice', () => {
    // The loaded-in-this-shell guard, and then with the guard out of the way.
    const guarded = runRaw(null, [`source ${HOOK} 2>/dev/null`, ...typed, SHOW], [THEIRS])
    expect(count(trapBody(guarded), '_redlog_debug_trap')).toBe(1)
    expect(count(trapBody(guarded), 'THEIRS<')).toBe(1)
    const unguarded = runRaw(null, ['unset _REDLOG_HOOK_LOADED_IN', `source ${HOOK} 2>/dev/null`, STUB, ...typed, SHOW], [THEIRS])
    expect(count(trapBody(unguarded), '_redlog_debug_trap')).toBe(1)
    expect(count(trapBody(unguarded), 'THEIRS<')).toBe(1)
    expect(starts(events(unguarded)).filter((c) => typed.includes(c))).toEqual(typed)
  })

  itChain('still records after another tool sets its trap at a later prompt (bash-preexec style)', () => {
    // A prompt command that installs its trap, as bash-preexec does on the
    // first prompt and starship's init may do after the hook is loaded.
    const before = [
      `_late() { trap 'echo "LATER<$BASH_COMMAND>" >&2' DEBUG; }`,
      'PROMPT_COMMAND=_late'
    ]
    const out = runRaw(null, typed, before)
    expect(starts(events(out))).toEqual(typed)
    for (const c of typed) expect(marks(out, 'LATER').filter((t) => t === c), c).toHaveLength(1)
    // Seen by the trap, not reconstructed from history afterwards.
    expect(dispositions(out)).toEqual(typed.map((c) => [c, 'interactive']))
  })

  itChain('still records after a typed command replaces the trap', () => {
    const swap = `trap 'echo "LATER<$BASH_COMMAND>" >&2' DEBUG`
    const out = runRaw(null, [swap, ...typed], [])
    const ev = events(out)
    // The line that replaced it was seen before it ran; the rest keep being seen
    // from the next prompt on, and the new trap keeps running.
    expect(starts(ev)).toEqual([swap, ...typed])
    for (const c of typed) expect(marks(out, 'LATER').filter((t) => t === c), c).toHaveLength(1)
    expect(dispositions(out)).toEqual([swap, ...typed].map((c) => [c, 'interactive']))
  })
})

// Bash 5.1 made PROMPT_COMMAND an array whose elements each run as a command.
// `"${PROMPT_COMMAND:-}"` is element 0 only, so the rest ran after the hook had
// armed its trap and were recorded as things the operator typed.
describe.skipIf(process.platform === 'win32' || bashMajor < 5 || (bashMajor === 5 && bashMinor < 1))(
  `bash adapter with an array PROMPT_COMMAND (bash ${bashMajor}.${bashMinor}; arrays are not prompt commands before 5.1)`, () => {
    const typed = ['echo one', 'pwd', 'echo three']
    const starts = (stderr: string): string[] =>
      [...stderr.matchAll(/EVENT command_start \[([^\]]*)\]/g)].map((m) => m[1]).filter((c) => c !== 'exit')
    // `$((n))` so the echoed definition is not mistaken for output (see `marks`).
    const ARRAY = [`PROMPT_COMMAND=('echo "PC<$((1))>" >&2' 'echo "PC<$((2))>" >&2' 'echo "PC<$((3))>" >&2')`]

    it('runs every element in order, and records none of them', () => {
      const out = runRaw(null, typed, ARRAY)
      expect(starts(out)).toEqual(typed)
      const seen = marks(out, 'PC')
      // One round per prompt, always 1, 2, 3.
      expect(seen.length).toBeGreaterThanOrEqual(typed.length * 3)
      expect(seen.length % 3).toBe(0)
      expect(seen).toEqual(Array.from({ length: seen.length / 3 }, () => ['1', '2', '3']).flat())
      expect(dispositions(out)).toEqual(typed.map((c) => [c, 'interactive']))
    })

    it('does not record an element that is a function, or a trailing semicolon', () => {
      const before = [`pcf() { :; }`, `PROMPT_COMMAND=('pcf' 'history -a;' ':')`]
      const out = runRaw(null, typed, before)
      expect(starts(out)).toEqual(typed)
      expect(out.split('\n').filter((l) => l.startsWith('EVENT')).join('\n')).not.toContain('_redlog_')
    })

    it('records the typed command once beside an existing DEBUG trap', () => {
      const out = runRaw(null, typed, [...ARRAY, `trap 'echo "THEIRS<$BASH_COMMAND>" >&2' DEBUG`])
      expect(starts(out)).toEqual(typed)
      for (const c of typed) expect(marks(out, 'THEIRS').filter((t) => t === c), c).toHaveLength(1)
    })
  })
