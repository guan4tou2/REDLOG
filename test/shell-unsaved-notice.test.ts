import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { findShellTarget, runInShell, type ShellTarget } from './helpers/zsh-pty'

// FR-009, the half the "files missing" notice never covered. RedLog leaves
// api-port and api-token behind when it quits, and removes active-identity.json
// when its project closes. With the files there and no identity, a send that
// fails is dropped by design — "no identity" is "no project to record into" —
// and before this the operator was told nothing at all: not in zsh, and bash
// had no notice of any kind.
//
// Driven the way an operator's terminal runs it, without a PTY: an interactive
// shell (`zsh -i`, `bash -i`) reading its commands from stdin, in a throwaway
// HOME (and ZDOTDIR), with a `curl` on PATH whose exit status is read from a
// file at each call — 7 is a refused connection, 22 is `curl -f` on an HTTP
// error such as the 503 RedLog answers with no project open, 0 is delivered.
// A command can rewrite that file, so one session can fail, recover and fail
// again.
//
// REDLOG_TEST_HOOK_DIR points the shells at another copy of the hooks, which is
// how these were checked against the adapters before the notice existed.
//
// Only a terminal that has recorded is told it stopped (owner, 2026-12-27): a
// terminal opened while RedLog was never started, or never had a project open,
// says nothing. A scenario with `recorded` delivers its first command and then
// sets the fake curl (and the files) the way the case starts.

const target: ShellTarget | null = findShellTarget()
const describeShell = target ? describe : describe.skip

const hookDir = (): string =>
  process.env.REDLOG_TEST_HOOK_DIR ?? target!.toShellPath(path.join(__dirname, '..', 'hooks'))

type Shell = 'zsh' | 'bash'

interface Scenario {
  shell: Shell
  /** Exit status of the fake curl at the start. */
  curl: number
  identity: boolean
  /** Write api-port / api-token. */
  files?: boolean
  /** Deliver a first command before `curl` and `files` take effect. */
  recorded?: boolean
  commands: string[]
}

interface Outcome { transcript: string; spooled: number; calls: number; statusCalls: number; raw: string }

const NOT_RECORDED = 'this terminal is not being recorded'

function script(s: Scenario): string {
  const ident = s.identity
    ? `printf '%s' '{"engagementId":"eng-1","operatorId":"op-1"}' > "$HOME/.redlog/active-identity.json"`
    : ''
  const files = s.files === false && !s.recorded
    ? ''
    : `printf 6660 > "$HOME/.redlog/api-port"; printf tok > "$HOME/.redlog/api-token"`
  const commands = s.recorded
    ? [`printf ${s.curl} > "$RCF"${s.files === false ? '; rm -f "$HOME/.redlog/api-port" "$HOME/.redlog/api-token"' : ''}; echo live-first`, ...s.commands]
    : s.commands
  // The relay would try to open ptys for a relayed `echo`; this is about the
  // sender, so the commands used here are classed native in the overlay.
  const shellRun = s.shell === 'zsh'
    ? `zsh -d -i < "$work/cmds" > "$work/out" 2>&1`
    : `bash --rcfile "$work/bashrc" -i < "$work/cmds" > "$work/out" 2>&1`
  return `set -u
work=$(mktemp -d "\${TMPDIR:-/tmp}/redlog-unsaved.XXXXXX")
trap 'rm -rf "$work"' EXIT
export HOME="$work/home" ZDOTDIR="$work/zdot" RCF="$work/rc" BRC="$work/bashrc"
mkdir -p "$HOME/.redlog" "$ZDOTDIR" "$work/bin"
${files}
${ident}
printf '%s' '{"native":["echo","printf","redlog"]}' > "$HOME/.redlog/command-class.json"
printf '%s' '${s.recorded ? 0 : s.curl}' > "$RCF"
cat > "$work/bin/curl" <<'FAKE'
#!/bin/sh
cat > /dev/null 2>&1
echo "$*" >> "$RCF.calls"
exit "$(cat "$RCF")"
FAKE
chmod +x "$work/bin/curl"
export PATH="$work/bin:$PATH"
unset _REDLOG_DIR _REDLOG_HOST WSL_DISTRO_NAME REDLOG_EXTERNAL_SESSION REDLOG_TERMINAL REDLOG_TERMINAL_ID REDLOG_PAYLOAD_BUILDER
# The prompt-time sender (curl) is what the fake curl stands in for; the outbox
# sender that replaces it on the prompt has its own test (#25).
export REDLOG_SENDER=off
printf '%s\\n' 'unsetopt BG_NICE 2>/dev/null' 'PS1=' 'source "${hookDir()}/shell-zsh-hook.zsh"' > "$ZDOTDIR/.zshrc"
printf '%s\\n' 'PS1=' 'source "${hookDir()}/shell-bash-hook.sh"' > "$work/bashrc"
cat > "$work/cmds" <<'CMDS'
${commands.join('\n')}
CMDS
${shellRun}
echo '@@OUT'; cat "$work/out"
echo "@@SPOOLED $(find "$HOME/.redlog/pending" -name '*.json' 2>/dev/null | wc -l | tr -d ' ')"
echo "@@CALLS $(cat "$RCF.calls" 2>/dev/null | wc -l | tr -d ' ')"
echo "@@STATUSCALLS $(cat "$RCF.calls" 2>/dev/null | grep -c -E 'api/(health|recording)' | tr -d ' ')"
`
}

async function run(s: Scenario): Promise<Outcome> {
  const r = await runInShell(target!, script(s), { timeoutMs: 60_000 })
  const out = r.stdout
  const at = out.indexOf('@@OUT\n')
  expect(at, `harness did not finish: ${r.stderr.slice(0, 400)}`).toBeGreaterThanOrEqual(0)
  const end = out.indexOf('@@SPOOLED ')
  return {
    transcript: out.slice(at + 6, end),
    spooled: Number(/@@SPOOLED (\d+)/.exec(out)?.[1] ?? NaN),
    calls: Number(/@@CALLS (\d+)/.exec(out)?.[1] ?? NaN),
    statusCalls: Number(/@@STATUSCALLS (\d+)/.exec(out)?.[1] ?? NaN),
    raw: out + r.stderr
  }
}

const count = (text: string, needle: string): number => text.split(needle).length - 1

describeShell('a terminal says when its commands are being dropped', () => {
  for (const shell of ['zsh', 'bash'] as const) {
    describe(shell, () => {
      // The owner's case: RedLog was never started, or never opened a project,
      // while this terminal was open. Nothing was being recorded, so nothing
      // stopped, and the terminal says nothing at all.
      it('never recorded, RedLog not running, no project: no notice, nothing spooled', async () => {
        const o = await run({ shell, curl: 7, identity: false, commands: ['echo first-cmd', 'echo second-cmd'] })
        expect(o.transcript).toContain('second-cmd')
        expect(o.calls, 'the sender never tried').toBeGreaterThan(0)
        expect(o.transcript, o.raw).not.toContain('[redlog]')
        expect(o.spooled).toBe(0)
      }, 90_000)

      it('never recorded, RedLog answering with no project open: no notice', async () => {
        const o = await run({ shell, curl: 22, identity: false, commands: ['echo first-cmd', 'echo second-cmd'] })
        expect(o.transcript).toContain('second-cmd')
        expect(o.transcript, o.raw).not.toContain('[redlog]')
      }, 90_000)

      it('never recorded, without the port and token files: no notice', async () => {
        const o = await run({ shell, curl: 7, identity: false, files: false, commands: ['echo first-cmd', 'echo second-cmd'] })
        expect(o.transcript).toContain('second-cmd')
        expect(o.transcript, o.raw).not.toContain('[redlog]')
      }, 90_000)

      it('never recorded, with a project and RedLog closed: spooled, no notice', async () => {
        const o = await run({ shell, curl: 7, identity: true, files: false, commands: ['echo first-cmd', 'echo second-cmd'] })
        expect(o.spooled, o.raw).toBeGreaterThan(0)
        expect(o.transcript, o.raw).not.toContain('[redlog]')
      }, 90_000)

      it('recorded, then RedLog not running, no project: one notice across two commands, nothing spooled', async () => {
        const o = await run({ shell, recorded: true, curl: 7, identity: false, commands: ['echo first-cmd', 'echo second-cmd'] })
        expect(o.transcript).toContain('first-cmd')
        expect(o.transcript).toContain('second-cmd')
        expect(o.calls, 'the sender never tried').toBeGreaterThan(0)
        expect(count(o.transcript, NOT_RECORDED), o.raw).toBe(1)
        expect(o.transcript).toContain('[redlog] RedLog is not reachable; this terminal is not being recorded')
        expect(o.spooled).toBe(0)
      }, 90_000)

      it('recorded, then RedLog answering with no project open: says that instead', async () => {
        const o = await run({ shell, recorded: true, curl: 22, identity: false, commands: ['echo first-cmd', 'echo second-cmd'] })
        expect(count(o.transcript, NOT_RECORDED), o.raw).toBe(1)
        expect(o.transcript).toContain('[redlog] no project is open in RedLog; this terminal is not being recorded')
        expect(o.spooled).toBe(0)
      }, 90_000)

      // The notice is once per reason, not once per terminal: a terminal told
      // "not reachable" stayed silent when the app came up on the project list.
      const NOT_REACHABLE = '[redlog] RedLog is not reachable; this terminal is not being recorded'
      const NO_PROJECT = '[redlog] no project is open in RedLog; this terminal is not being recorded'

      it('not reachable, then the app is up with no project open: the new reason is said once', async () => {
        const o = await run({
          shell, recorded: true, curl: 7, identity: false,
          commands: ['echo down-1', 'echo down-2', 'printf 22 > "$RCF"; echo up-1', 'echo up-2', 'echo up-3']
        })
        expect(count(o.transcript, NOT_REACHABLE), o.raw).toBe(1)
        expect(count(o.transcript, NO_PROJECT), o.raw).toBe(1)
        expect(o.transcript.indexOf(NO_PROJECT)).toBeGreaterThan(o.transcript.indexOf(NOT_REACHABLE))
        expect(o.spooled).toBe(0)
      }, 90_000)

      it('no project open, then the app goes away: the new reason is said once', async () => {
        const o = await run({
          shell, recorded: true, curl: 22, identity: false,
          commands: ['echo up-1', 'echo up-2', 'printf 7 > "$RCF"; echo down-1', 'echo down-2', 'echo down-3']
        })
        expect(count(o.transcript, NO_PROJECT), o.raw).toBe(1)
        expect(count(o.transcript, NOT_REACHABLE), o.raw).toBe(1)
        expect(o.transcript.indexOf(NOT_REACHABLE)).toBeGreaterThan(o.transcript.indexOf(NO_PROJECT))
      }, 90_000)

      // A spooled event is a kept one: it clears the latch as a delivered one
      // does, so the next loss — here the same reason as the first — is said.
      it('no project, then a spooled event, then no project again: said again', async () => {
        const IDENT = `printf '%s' '{"engagementId":"eng-1","operatorId":"op-1"}' > "$HOME/.redlog/active-identity.json"`
        const o = await run({
          shell, recorded: true, curl: 22, identity: false,
          commands: ['echo lost-1', 'echo lost-2', `${IDENT}; echo kept-1`, 'echo kept-2', 'rm "$HOME/.redlog/active-identity.json"; echo lost-3', 'echo lost-4']
        })
        expect(o.spooled, o.raw).toBeGreaterThan(0)
        expect(count(o.transcript, NO_PROJECT), o.raw).toBe(2)
        expect(o.transcript.lastIndexOf(NO_PROJECT)).toBeGreaterThan(o.transcript.indexOf('kept-2'))
      }, 90_000)

      // The files-missing line is a notice of its own wording; it is the first
      // time this loss is said, so the dead port that follows is not a news.
      it('files missing, then back with nothing listening: the loss is not said a second time', async () => {
        const o = await run({
          shell, recorded: true, curl: 7, identity: false, files: false,
          commands: ['echo lost-1', 'printf 6660 > "$HOME/.redlog/api-port"; printf tok > "$HOME/.redlog/api-token"; echo lost-2', 'echo lost-3']
        })
        expect(count(o.transcript, 'not reachable'), o.raw).toBe(1)
        expect(count(o.transcript, NOT_RECORDED), o.raw).toBe(0)
      }, 90_000)

      // `redlog status` is the only thing that asks RedLog how it is. The
      // prompt, the sender and the notice work from what the send answered.
      it('only `redlog status` asks RedLog how it is', async () => {
        const quiet = await run({ shell, curl: 0, identity: true, commands: ['echo a', 'echo b', 'echo c'] })
        expect(quiet.calls, 'the sender never tried').toBeGreaterThan(0)
        expect(quiet.statusCalls, quiet.raw).toBe(0)
        const asked = await run({ shell, curl: 0, identity: true, commands: ['echo a', 'redlog status'] })
        expect(asked.statusCalls, asked.raw).toBeGreaterThan(0)
      }, 90_000)

      it('identity present and the send fails: spooled, and no notice', async () => {
        const o = await run({ shell, curl: 7, identity: true, commands: ['echo first-cmd', 'echo second-cmd'] })
        expect(o.spooled, o.raw).toBeGreaterThan(0)
        expect(count(o.transcript, NOT_RECORDED), o.raw).toBe(0)
      }, 90_000)

      it('a send that succeeds re-arms the notice, so a later loss is announced again', async () => {
        const o = await run({
          shell, recorded: true, curl: 22, identity: false,
          commands: [
            'echo lost-one',
            // command_start of this line is dropped, its command_end delivered.
            'printf 0 > "$RCF"; echo back-up',
            'echo delivered',
            // Delivered at its start, dropped at its end.
            'printf 22 > "$RCF"; echo down-again',
            'echo lost-two'
          ]
        })
        expect(count(o.transcript, NOT_RECORDED), o.raw).toBe(2)
        const second = o.transcript.lastIndexOf(NOT_RECORDED)
        expect(second, 'the second notice came before the second loss').toBeGreaterThan(o.transcript.indexOf('down-again'))
        expect(second).toBeLessThan(o.transcript.indexOf('lost-two'))
        expect(o.spooled).toBe(0)
      }, 90_000)

      // `exec` is the same terminal: what it recorded before still counts,
      // here on the prompt path, where no outbox file carries it over.
      // Loaded while RedLog was running with a project open (port, token and
      // identity all there): recording from the start (coordinator decision,
      // 2026-12-27). A loss before its first delivered command is still said.
      const ID_GONE = 'rm -f "$HOME/.redlog/active-identity.json"'
      it('loaded with RedLog running and a project open, lost before any delivery: told once', async () => {
        const o = await run({ shell, curl: 7, identity: true, commands: [`${ID_GONE}; echo gone-1`, 'echo gone-2', 'echo gone-3'] })
        expect(o.transcript).toContain('gone-3')
        expect(count(o.transcript, '[redlog] RedLog is not reachable; this terminal is not being recorded'), o.raw).toBe(1)
      }, 90_000)

      it('loaded with a project open, then the port and token files go before any delivery: told once', async () => {
        const o = await run({ shell, curl: 7, identity: true, commands: ['rm -f "$HOME/.redlog/api-port" "$HOME/.redlog/api-token"; echo gone-1', 'echo gone-2'] })
        expect(o.transcript).toContain('gone-2')
        expect(count(o.transcript, 'not reachable'), o.raw).toBe(1)
        expect(o.transcript).toContain('commands are running without live recording')
      }, 90_000)

      it('loaded with a project open, `redlog stop`, then lost: nothing said', async () => {
        const o = await run({ shell, curl: 7, identity: true, commands: ['redlog stop', `${ID_GONE}; echo gone-1`, 'echo gone-2'] })
        expect(o.transcript).toContain('gone-2')
        expect(count(o.transcript, NOT_RECORDED), o.raw).toBe(0)
        expect(o.transcript).not.toContain('not reachable')
      }, 90_000)

      it('recorded, then `exec` of the same shell, then RedLog goes: told once', async () => {
        // RedLog goes as the shell is replaced: the new shell delivers nothing.
        const again = shell === 'zsh' ? 'printf 7 > "$RCF"; exec zsh -d -i' : 'printf 7 > "$RCF"; exec bash --rcfile "$BRC" -i'
        const o = await run({ shell, curl: 0, identity: false, commands: ['echo live', again, 'echo after-exec', 'echo after-2'] })
        expect(o.transcript).toContain('after-2')
        expect(count(o.transcript, '[redlog] RedLog is not reachable; this terminal is not being recorded'), o.raw).toBe(1)
      }, 90_000)

      it('a terminal stopped with `redlog stop` is not told it is losing anything', async () => {
        const o = await run({ shell, curl: 0, identity: false, commands: ['echo live', 'redlog stop', 'printf 7 > "$RCF"; echo while-stopped', 'echo still-stopped'] })
        expect(o.transcript).toContain('recording stopped in this terminal')
        expect(o.transcript).toContain('still-stopped')
        expect(count(o.transcript, NOT_RECORDED), o.raw).toBe(0)
      }, 90_000)

      it('a paused RedLog answers 200, so nothing is said', async () => {
        const o = await run({ shell, curl: 0, identity: true, commands: ['echo paused-cmd', 'echo paused-again'] })
        expect(o.calls).toBeGreaterThan(0)
        expect(count(o.transcript, NOT_RECORDED), o.raw).toBe(0)
        expect(o.transcript).not.toContain('not reachable')
      }, 90_000)

      it('recorded, then the port and token files go: the existing notice, once, and not a second line', async () => {
        const o = await run({ shell, recorded: true, curl: 7, identity: false, files: false, commands: ['echo first-cmd', 'echo second-cmd'] })
        expect(count(o.transcript, 'not reachable'), o.raw).toBe(1)
        expect(o.transcript).toContain('no project is open; commands and output are not being saved')
        expect(count(o.transcript, NOT_RECORDED)).toBe(0)
      }, 90_000)
    })
  }
})
