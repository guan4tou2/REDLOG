import { describe, it, expect, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

// #25. bash 3.2 reads `read -d ''` one byte per system call, so reading the
// three command-class files at every command cost 2–7 ms. `_redlog_class_of`
// now reads them only when one may have changed since the last read, judged
// by a stamp file this shell touches just before it reads. What this holds is
// that the shortcut is invisible: an edit, a replacement, a deletion or a new
// file is seen at the next command, as when every command read the files. The
// zsh adapter's cache is tested in zsh-class-cache.test.ts.

const POSIX = process.platform !== 'win32'
const describePosix = POSIX ? describe : describe.skip
const HOOK = path.join(__dirname, '..', 'hooks', 'shell-bash-hook.sh')

const SCRIPT = `
set -u
W=$(mktemp -d)
export HOME="$W"
mkdir -p "$W/.redlog"
unset _REDLOG_DIR _REDLOG_HOST WSL_DISTRO_NAME REDLOG_EXTERNAL_SESSION _REDLOG_CLASS_STAMP _REDLOG_BASH_RETURN
source "$HOOK"
O="$W/.redlog/command-class.json"
P="$W/.redlog/terminal-profiles.json"
reads=0
eval "_rl_orig_$(declare -f _redlog_read_text)"
_redlog_read_text() { reads=$((reads + 1)); _rl_orig__redlog_read_text "$@"; }
ask() { _redlog_class_of "$1" "$HOME"; printf 'STEP\\t%s\\t%s\\n' "$2" "$_redlog_class"; }
put() { printf '%s\\n' "$2" > "$W/.redlog/tmp.json"; mv "$W/.redlog/tmp.json" "$1"; }

[[ -n "$_REDLOG_CLASS_STAMP" && -f "$_REDLOG_CLASS_STAMP" ]] && printf 'STEP\\tstamp\\tmade\\n'
printf 'STEP\\tstamp mode\\t%s\\n' "$(ls -l "$_REDLOG_CLASS_STAMP" | cut -c1-10)"

ask 'foo-tool --x' 'cold'
reads=0
ask 'foo-tool --x' 'warm'
printf 'STEP\\twarm reads\\t%s\\n' "$reads"

put "$O" '{"native":["foo-tool"]}'
ask 'foo-tool --x' 'overlay written'
printf '%s\\n' '{"pty":["foo-tool"]}' > "$O"
ask 'foo-tool --x' 'overlay rewritten in place'
rm -f "$O"
ask 'foo-tool --x' 'overlay deleted'
put "$P" '{"version":1,"profiles":[{"id":"pack/ligolo","name":"Ligolo-ng","mode":"native","executables":["ligolo-proxy"],"reason":"r"}],"held":{}}'
ask 'ligolo-proxy -x' 'snapshot appeared'
rm -f "$P"

# A file replaced by one with an older modification time: no builtin can see
# it, so the 30 seconds are what bound it.
ask 'foo-tool --x' 'before old file'
printf '%s\\n' '{"native":["foo-tool"]}' > "$W/.redlog/tmp.json"
touch -t 200001010000 "$W/.redlog/tmp.json"
mv "$W/.redlog/tmp.json" "$O"
ask 'foo-tool --x' 'old file, within 30 s'
_REDLOG_CLASS_AT=$((SECONDS - 31))
ask 'foo-tool --x' 'old file, after 30 s'
rm -f "$O"
ask 'foo-tool --x' 'reset'

# A subshell reads, but never touches the shell's stamp.
touch -t 200001010000 "$_REDLOG_CLASS_STAMP"
( _REDLOG_CLASS_AT=-100; _redlog_class_of 'foo-tool --x' "$HOME" )
if [[ "$_REDLOG_CLASS_STAMP" -nt "$W/.redlog" ]]; then printf 'STEP\\tsubshell\\ttouched\\n'; else printf 'STEP\\tsubshell\\tuntouched\\n'; fi

# Without a stamp, the files are read at every command.
rm -f "$_REDLOG_CLASS_STAMP"
ask 'foo-tool --x' 'no stamp, first'
reads=0
ask 'foo-tool --x' 'no stamp, second'
printf 'STEP\\tno stamp reads\\t%s\\n' "$reads"

# The one-line file the DEBUG trap revival sources: used as it is, and not
# sourced when it says anything else.
printf 'STEP\\treturn file\\t%s\\n' "$(cat "$_REDLOG_BASH_RETURN")"
printf 'echo SOURCED-OTHER\\n' > "$_REDLOG_BASH_RETURN"
_redlog_revive_debug_trap
rm -f "$_REDLOG_BASH_RETURN"
( set -e; _redlog_revive_debug_trap; printf 'STEP\\tset -e, file gone\\tsurvived\\n' )

stamp=$_REDLOG_CLASS_STAMP
: > "$stamp"
_redlog_exit_cleanup
[[ -e "$stamp" ]] || printf 'STEP\\texit cleanup\\tremoved\\n'
rm -rf "$W"
`

describePosix('the bash command-class files are read only when they may have changed', () => {
  const steps = new Map<string, string>()
  let stdout = ''

  beforeAll(() => {
    const run = spawnSync('bash', ['-c', SCRIPT], {
      encoding: 'utf8',
      env: { ...process.env, HOOK },
      timeout: 120_000
    })
    stdout = run.stdout
    if (!stdout.includes('STEP')) throw new Error(`no output.\nstdout: ${stdout.slice(0, 500)}\nstderr: ${run.stderr.slice(0, 800)}`)
    for (const l of stdout.split('\n')) {
      const p = l.split('\t')
      if (p[0] === 'STEP') steps.set(p[1], p[2])
    }
  }, 180_000)

  it('makes an owner-only stamp for this shell', () => {
    expect(steps.get('stamp')).toBe('made')
    expect(steps.get('stamp mode')).toBe('-rw-------')
  })

  it('reads no file for a command when nothing changed', () => {
    expect(steps.get('cold')).toBe('relayed')
    expect(steps.get('warm')).toBe('relayed')
    expect(steps.get('warm reads')).toBe('0')
  })

  it('sees an overlay written, rewritten in place and deleted, and a snapshot that appears, at the next command', () => {
    expect(steps.get('overlay written')).toBe('native')
    expect(steps.get('overlay rewritten in place')).toBe('pty')
    expect(steps.get('overlay deleted')).toBe('relayed')
    expect(steps.get('snapshot appeared')).toBe('native')
  })

  it('sees a file replaced by an older one within 30 seconds', () => {
    expect(steps.get('before old file')).toBe('relayed')
    // Recorded, not wanted: the bound the comment in the hook states.
    expect(['relayed', 'native']).toContain(steps.get('old file, within 30 s'))
    expect(steps.get('old file, after 30 s')).toBe('native')
    expect(steps.get('reset')).toBe('relayed')
  })

  it('leaves the stamp to the shell: a subshell does not touch it', () => {
    expect(steps.get('subshell')).toBe('untouched')
  })

  it('reads the files at every command without a stamp', () => {
    expect(steps.get('no stamp, second')).toBe('relayed')
    expect(Number(steps.get('no stamp reads'))).toBeGreaterThanOrEqual(1)
  })

  it('sources the one-line return file only when it says return 0, and survives set -e without it', () => {
    expect(steps.get('return file')).toBe('return 0')
    expect(stdout).not.toContain('SOURCED-OTHER')
    expect(steps.get('set -e, file gone')).toBe('survived')
  })

  it('removes the stamp at exit', () => {
    expect(steps.get('exit cleanup')).toBe('removed')
  })
})
