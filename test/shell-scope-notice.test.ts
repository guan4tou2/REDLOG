import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { findShellTarget, runInShell, type ShellTarget } from './helpers/zsh-pty'

// D9d: a command that hit a target the project's scope explicitly excludes is
// still recorded, and the next prompt says so on stderr, once per target. The
// server marks such a command_start in its 201 answer (`{"scope_excluded":"…"`
// first); the hook reads that answer from a file curl wrote with `-o`.
//
// Driven like test/shell-unsaved-notice.test.ts: an interactive `zsh -i` /
// `bash -i` reading stdin, a throwaway HOME, and a fake `curl` on PATH. The
// fake writes the contents of "$RCF.reply" to its `-o` file, so a command can
// change what the "server" answers, and records `<subtype> <argv>` per call.

const target: ShellTarget | null = findShellTarget()
const describeShell = target ? describe : describe.skip

const hookDir = (): string =>
  process.env.REDLOG_TEST_HOOK_DIR ?? target!.toShellPath(path.join(__dirname, '..', 'hooks'))

type Shell = 'zsh' | 'bash'

interface Scenario {
  shell: Shell
  /** Exit status of the fake curl. */
  curl: number
  /** Shell command that writes the reply file's content (run before the shell starts). */
  reply: string
  commands: string[]
  /** Shell lines run before the shell under test starts. */
  env?: string
}

interface Outcome {
  transcript: string
  calls: string[]
  /** Spooled files that hold a command_start, and a command_end. */
  spooledStarts: number
  spooledEnds: number
  raw: string
}

const line = (t: string): string => `[redlog] ${t} is excluded from this project's scope; the command was still recorded`
// No trailing newline: RedLog's own answer has none.
const reply = (t: string): string => `printf '%s' '{"scope_excluded":"${t}","id":"x"}' > "$RCF.reply"`
const plain = `printf '%s' '{"id":"x"}' > "$RCF.reply"`

function script(s: Scenario): string {
  const shellRun = s.shell === 'zsh'
    ? `zsh -d -i < "$work/cmds" > "$work/out" 2>&1`
    : `bash --rcfile "$work/bashrc" -i < "$work/cmds" > "$work/out" 2>&1`
  return `set -u
work=$(mktemp -d "\${TMPDIR:-/tmp}/redlog-scope.XXXXXX")
trap 'rm -rf "$work"' EXIT
export HOME="$work/home" ZDOTDIR="$work/zdot" RCF="$work/rc"
mkdir -p "$HOME/.redlog" "$ZDOTDIR" "$work/bin"
printf 6660 > "$HOME/.redlog/api-port"; printf tok > "$HOME/.redlog/api-token"
printf '%s' '{"engagementId":"eng-1","operatorId":"op-1"}' > "$HOME/.redlog/active-identity.json"
printf '%s' '{"native":["echo","printf","redlog"]}' > "$HOME/.redlog/command-class.json"
printf '%s' '${s.curl}' > "$RCF"
${s.reply}
cat > "$work/bin/curl" <<'FAKE'
#!/bin/sh
out=""
prev=""
for a in "$@"; do
  [ "$prev" = "-o" ] && out="$a"
  prev="$a"
done
body=$(cat)
sub=other
case "$body" in
  *command_start*) sub=command_start ;;
  *command_end*) sub=command_end ;;
esac
echo "$sub $*" >> "$RCF.calls"
rc=$(cat "$RCF")
if [ "$rc" = 0 ] && [ -n "$out" ]; then cat "$RCF.reply" > "$out"; fi
exit "$rc"
FAKE
chmod +x "$work/bin/curl"
export PATH="$work/bin:$PATH"
unset _REDLOG_DIR _REDLOG_HOST WSL_DISTRO_NAME REDLOG_EXTERNAL_SESSION REDLOG_TERMINAL REDLOG_TERMINAL_ID REDLOG_PAYLOAD_BUILDER
# The prompt-time sender (curl) is what the fake curl stands in for; the outbox
# sender that replaces it on the prompt has its own test (#25).
export REDLOG_SENDER=off
${s.env ?? ''}
printf '%s\\n' 'unsetopt BG_NICE 2>/dev/null' 'PS1=' 'source "${hookDir()}/shell-zsh-hook.zsh"' > "$ZDOTDIR/.zshrc"
printf '%s\\n' 'PS1=' 'source "${hookDir()}/shell-bash-hook.sh"' > "$work/bashrc"
cat > "$work/cmds" <<'CMDS'
${s.commands.join('\n')}
CMDS
${shellRun}
echo '@@OUT'; cat "$work/out"
echo '@@CALLS'; cat "$RCF.calls" 2>/dev/null
echo '@@SPOOL'
grep -l command_start "$HOME/.redlog/pending/"* 2>/dev/null | wc -l
grep -l command_end "$HOME/.redlog/pending/"* 2>/dev/null | wc -l
`
}

async function run(s: Scenario): Promise<Outcome> {
  const r = await runInShell(target!, script(s), { timeoutMs: 60_000 })
  const out = r.stdout
  const at = out.indexOf('@@OUT\n')
  expect(at, `harness did not finish: ${r.stderr.slice(0, 400)}`).toBeGreaterThanOrEqual(0)
  const end = out.indexOf('@@CALLS\n')
  const spool = out.indexOf('@@SPOOL\n')
  const counts = out.slice(spool + 8).split('\n').map((l) => Number(l.trim()))
  return {
    transcript: out.slice(at + 6, end),
    calls: out.slice(end + 8, spool).split('\n').filter(Boolean),
    spooledStarts: counts[0],
    spooledEnds: counts[1],
    raw: out + r.stderr
  }
}

const count = (text: string, needle: string): number => text.split(needle).length - 1

describeShell('a terminal says when a command hit a target the scope excludes', () => {
  for (const shell of ['zsh', 'bash'] as const) {
    describe(shell, () => {
      it('says each target once in a shell, after the command that hit it', async () => {
        // cmd-d is answered 10.9.8.8 and puts the first target back for cmd-e:
        // a target already said stays said, with another one in between.
        const o = await run({
          shell, curl: 0, reply: reply('10.9.8.7'),
          commands: ['echo cmd-a', 'echo cmd-b', `${reply('10.9.8.8')}; echo cmd-c`, `${reply('10.9.8.7')}; echo cmd-d`, 'echo cmd-e', 'echo cmd-f']
        })
        expect(count(o.transcript, line('10.9.8.7')), o.raw).toBe(1)
        expect(count(o.transcript, line('10.9.8.8')), o.raw).toBe(1)
        expect(o.transcript.indexOf(line('10.9.8.7'))).toBeGreaterThan(o.transcript.indexOf('cmd-a'))
        expect(o.transcript.indexOf(line('10.9.8.7'))).toBeLessThan(o.transcript.indexOf('cmd-b'))
        expect(o.transcript.indexOf(line('10.9.8.8'))).toBeGreaterThan(o.transcript.indexOf('cmd-c'))
      }, 90_000)

      it('a reply without the key says nothing', async () => {
        const o = await run({ shell, curl: 0, reply: plain, commands: ['echo cmd-a', 'echo cmd-b'] })
        expect(o.calls.length, 'the sender never tried').toBeGreaterThan(0)
        expect(o.transcript, o.raw).not.toContain('excluded from this project')
      }, 90_000)

      it('a value with a character outside the allowed set says nothing and prints nothing of it', async () => {
        for (const bad of ['10.0.0.1\\033[31mX', '10.0.0.1 evil']) {
          const o = await run({
            shell, curl: 0,
            reply: `printf '{"scope_excluded":"${bad}","id":"x"}\\n' > "$RCF.reply"`,
            commands: ['echo cmd-a', 'echo cmd-b']
          })
          expect(o.calls.length, 'the sender never tried').toBeGreaterThan(0)
          expect(o.transcript, o.raw).not.toContain('excluded from this project')
          expect(o.transcript).not.toContain('10.0.0.1')
          expect(o.transcript).not.toContain('\u001b')
          expect(o.transcript).not.toContain('evil')
        }
      }, 90_000)

      it('a failed send ignores a stale reply file', async () => {
        const o = await run({
          shell, curl: 7, reply: plain,
          commands: [
            `printf '%s\\n' '{"scope_excluded":"10.1.1.1","id":"x"}' > "$HOME/.redlog/.reply.$$"; echo cmd-a`,
            'echo cmd-b'
          ]
        })
        expect(o.calls.length, 'the sender never tried').toBeGreaterThan(0)
        expect(o.transcript, o.raw).not.toContain('excluded from this project')
      }, 90_000)

      it('says it when the python builder wrote the event', async () => {
        const o = await run({
          shell, curl: 0, reply: reply('10.9.8.7'), env: 'export REDLOG_PAYLOAD_BUILDER=python',
          commands: ['echo cmd-a', 'echo cmd-b']
        })
        expect(count(o.transcript, line('10.9.8.7')), o.raw).toBe(1)
        expect(o.spooledStarts + o.spooledEnds, o.raw).toBe(0)
      }, 90_000)

      it('empties the reply file under noclobber', async () => {
        // The answer is the stored event, the command's text included. `>`
        // refuses an existing file under noclobber and would leave it there.
        const o = await run({
          shell, curl: 0, reply: reply('10.9.8.7'),
          commands: ['set -C', 'echo cmd-a', 'echo "size=$(wc -c < "$HOME/.redlog/.reply.$$" | tr -d " ")"']
        })
        expect(o.transcript, o.raw).toContain('size=0')
        expect(count(o.transcript, line('10.9.8.7')), o.raw).toBe(1)
      }, 90_000)

      it('a reply file curl could not write does not spool the stored command_start', async () => {
        // curl exits 23 only once the body arrives, and RedLog sends the body
        // after the row is committed: spooling it would store it twice. A
        // command_end asks for no reply file, so its 23 is an ordinary failure
        // and is spooled: the comparison that shows the spool was working.
        const o = await run({ shell, curl: 23, reply: plain, commands: ['echo cmd-a', 'echo cmd-b'] })
        expect(o.calls.filter((c) => c.startsWith('command_start ')).length, o.raw).toBeGreaterThan(0)
        expect(o.spooledStarts, o.raw).toBe(0)
        expect(o.spooledEnds, o.raw).toBeGreaterThan(0)
      }, 90_000)

      it('only command_start asks for a reply file', async () => {
        const o = await run({ shell, curl: 0, reply: plain, commands: ['echo cmd-a', 'echo cmd-b'] })
        const starts = o.calls.filter((c) => c.startsWith('command_start '))
        const ends = o.calls.filter((c) => c.startsWith('command_end '))
        expect(starts.length, o.raw).toBeGreaterThan(0)
        expect(ends.length, o.raw).toBeGreaterThan(0)
        for (const c of starts) expect(c).toMatch(/ -o \S*\.reply\.\d+/)
        for (const c of ends) expect(c).not.toContain(' -o ')
      }, 90_000)
    })
  }
})
