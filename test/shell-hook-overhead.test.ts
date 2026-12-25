import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { findShellTarget, runInShell, type ShellTarget } from './helpers/zsh-pty'
import golden from './fixtures/shell-session-golden.json'

// What the shell hooks cost on every Enter, and what they send for it.
//
// The adapters were made cheaper per command: the class answer cached in bash
// as zsh already did, the payload built without python3 on bash 3.2, and the
// recording check, the command id, the identity stamp and the spool count done
// with shell builtins instead of grep, date, find and `$( )`. Each of those is
// a place where the event could quietly change, so this holds two things:
//
//   1. The events. One scripted session — plain commands, quoting, a failure,
//      a non-ASCII line (the python builder), `redlog stop`/`start`, RedLog
//      refusing (spooled), RedLog refusing with no project (dropped, with its
//      notice), and a project switch — is run in zsh and in bash, and every
//      POST body, every spooled file and every `[redlog]` line must equal
//      `fixtures/shell-session-golden.json`. That file was written by this
//      test run against the hooks as they were before the change; only what
//      differs from run to run (times, ids, pids, the temporary directory) is
//      masked.
//   2. The cost. Per trivial command, how many times python3 and curl are
//      started, counted by stand-ins on PATH. An upper bound, not an exact
//      count: what it stops is the per-command python3 coming back.
//
// Driven like an operator's terminal without a PTY: an interactive shell
// reading its lines from stdin, in a throwaway HOME (and ZDOTDIR), with a fake
// curl that keeps each body and exits with the status in a file the session
// can rewrite. The golden session uses the native overlay and never starts
// the relay. REDLOG_TEST_HOOK_DIR points the shells at another copy of
// the hooks; REDLOG_SESSION_DUMP writes the normalised session to a file, which
// is how the golden file was made.

const target: ShellTarget | null = findShellTarget()
const describeShell = target ? describe : describe.skip

const hookDir = (): string =>
  process.env.REDLOG_TEST_HOOK_DIR ?? target!.toShellPath(path.join(__dirname, '..', 'hooks'))

type Shell = 'zsh' | 'bash'

const NATIVE = ['echo', 'printf', 'false', 'true', 'redlog', 'rm', 'mv', 'cd']
const IDENTITY = '{"engagementId":"eng-1","operatorId":"op-1"}'
// `unreachable` is RedLog closed: it removes the identity as it quits and
// leaves its port and token behind, so the POST is refused (curl's 7) with no
// identity to spool under (#25).
type RelayIdentity = 'project' | 'missing' | 'empty' | 'unreachable'

const SESSION = [
  'echo plain-one',
  `printf '%s\\n' "quo\\"te" 'and $HOME \`x\`'`,
  'false',
  // Not ASCII: the python builder's event, not the shell's.
  'echo café',
  // A tab in the working directory puts a control character in both events'
  // `cwd`. It used to reach the payload raw, `json.loads` refused it and both
  // events were dropped; it is written as `\t` now, and the events are sent.
  'cd "$TABDIR"',
  'echo in-tab-dir',
  'cd "$WORKDIR"',
  'redlog stop',
  'echo while-stopped',
  'redlog start',
  'printf 7 > "$RCF"; echo goes-to-spool',
  'echo spooled-too',
  'printf 0 > "$RCF"; echo back-again',
  'printf 7 > "$RCF"; mv "$HOME/.redlog/active-identity.json" "$HOME/id.saved"',
  'echo dropped-no-project',
  `printf 0 > "$RCF"; printf '%s' '{"engagementId":"eng-1","operatorId":"op-1"}' > "$HOME/.redlog/active-identity.json"`,
  'echo after-restore',
  `printf '%s' '{"engagementId":"eng-2","operatorId":"op-1"}' > "$HOME/.redlog/active-identity.json"`,
  'echo after-switch'
]

// Stands in for RedLog when the outbox sender (#25) does the sending: what the
// fake curl below does, as a listener. Each POST body is kept as the fake curl
// keeps it, and the status in $RCF decides the answer: 0 is a 201 (with
// "$RCF.reply" as the body when there is one), 22 a 503, anything else no
// answer at all, the connection dropped, which is what a refused curl (7) is
// to the sender.
const FAKE_SERVER = `import http.server, os, socket, socketserver, sys
cap, rcf, portfile = sys.argv[1:4]
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a):
        pass
    def reply(self, code, body):
        self.send_response(code)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def do_GET(self):
        self.reply(200, b'{"ok":true,"projectOpen":true}')
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        try:
            n = int(open(cap + '.n').read().strip())
        except (OSError, ValueError):
            n = 1000
        open(cap + '.n', 'w').write(str(n + 1))
        open(os.path.join(cap, '%d.json' % n), 'wb').write(body)
        rc = open(rcf).read().strip()
        if rc == '0':
            try:
                answer = open(rcf + '.reply', 'rb').read()
            except OSError:
                answer = b'{"ok":true}'
            self.reply(201, answer)
        elif rc == '22':
            self.reply(503, b'{}')
        else:
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
class Server(http.server.ThreadingHTTPServer):
    # HTTPServer.server_bind asks DNS for the host's full name, which took
    # tens of seconds on CI's macOS runners.
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = '127.0.0.1', self.server_address[1]
server = Server(('127.0.0.1', 0), H)
open(portfile + '.part', 'w').write(str(server.server_address[1]))
os.replace(portfile + '.part', portfile)
server.serve_forever()
`

type Transport = 'curl' | 'outbox'

function script(shell: Shell, lines: string[], counting: boolean, relayIdentity?: RelayIdentity, transport: Transport = 'curl'): string {
  const shellRun = shell === 'zsh'
    ? `zsh -d -i < "$work/cmds" > "$work/out" 2>&1`
    : `bash --rcfile "$work/bashrc" -i < "$work/cmds" > "$work/out" 2>&1`
  // Stand-ins that log their name and hand over to the real program.
  const shims = counting
    ? `for c in python3 grep date mktemp find wc; do
  real=$(command -v "$c") || continue
  printf '#!/bin/sh\\necho %s >> "$EXECLOG"\\nexec "%s" "$@"\\n' "$c" "$real" > "$work/bin/$c"
  chmod +x "$work/bin/$c"
done`
    : ''
  // Use real classification and a failed descriptor handshake so counting
  // a relay start never requires opening a PTY or holding terminal output.
  const relayShims = relayIdentity ? `for c in mkdir mktemp python3; do
  real=$(command -v "$c") || exit 1
  {
    printf '#!/bin/sh\\nreal="%s"\\nname="%s"\\n' "$real" "$c"
    cat <<'SHIM'
case "$name:$*" in
  mkdir:*redlog-relay.*|mktemp:*redlog-relay.*) echo "$name relay" >> "$EXECLOG" ;;
esac
if [ "$name" = python3 ]; then
  echo python3 >> "$EXECLOG"
  case "$1:$2" in
    */redlog-relay.py:pty)
      echo 'python3 pty' >> "$EXECLOG"
      [ "$3" = --dir ] || exit 1
      printf '\\n\\n' > "$4/pts"
      if [ -p "$4/ready" ]; then printf 'ready\\n' > "$4/ready"; fi
      exit 0 ;;
  esac
fi
exec "$real" "$@"
SHIM
  } > "$work/bin/$c"
  chmod +x "$work/bin/$c"
done
printf '#!/bin/sh\\necho probe-output\\nexit 37\\n' > "$work/bin/relay-probe"
chmod +x "$work/bin/relay-probe"` : ''
  // A UTF-8 locale, named the way this machine names it: bash 3.2 in the C
  // locale drops the bytes of `café` it reads, so the line recorded would
  // depend on the machine.
  return `set -u
export LC_ALL="$(locale -a 2>/dev/null | grep -i -m1 -E '^(c|en_us)\\.utf-?8$' || echo C)"
work=$(mktemp -d "\${TMPDIR:-/tmp}/redlog-overhead.XXXXXX")
# TMPDIR ends in a slash on macOS; the shell reports its cwd without the double.
work=$(cd "$work" && pwd)
trap 'rm -rf "$work"' EXIT
export HOME="$work/home" ZDOTDIR="$work/zdot" RCF="$work/rc" CAP="$work/cap" EXECLOG="$work/exec"
export WORKDIR="$work" TABDIR="$work/tab	dir"
mkdir -p "$HOME/.redlog" "$ZDOTDIR" "$work/bin" "$CAP" "$TABDIR"
: > "$EXECLOG"
printf 6660 > "$HOME/.redlog/api-port"; printf tok > "$HOME/.redlog/api-token"
${relayIdentity === 'missing' || relayIdentity === 'unreachable' ? '' :
    `printf '%s' '${relayIdentity === 'empty' ? '{}' : IDENTITY}' > "$HOME/.redlog/active-identity.json"`}
printf '%s' '{"native":${JSON.stringify(NATIVE)}}' > "$HOME/.redlog/command-class.json"
printf ${relayIdentity === 'unreachable' ? 7 : 0} > "$RCF"
${shims}
${relayShims}
cat > "$work/bin/curl" <<'FAKE'
#!/bin/sh
echo curl >> "$EXECLOG"
n=$(cat "$CAP.n" 2>/dev/null || echo 1000)
echo $((n + 1)) > "$CAP.n"
cat > "$CAP/$n.json"
exit "$(cat "$RCF")"
FAKE
chmod +x "$work/bin/curl"
${transport === 'outbox' ? `cat > "$work/server.py" <<'SERVER'
${FAKE_SERVER}SERVER
"$(command -v python3)" "$work/server.py" "$CAP" "$RCF" "$work/port" &
srv=$!
trap 'kill $srv 2>/dev/null; rm -rf "$work"' EXIT
i=0; while [ ! -s "$work/port" ] && [ $i -lt 500 ]; do sleep 0.02; i=$((i + 1)); done
cat "$work/port" > "$HOME/.redlog/api-port"` : ''}
export PATH="$work/bin:$PATH"
unset _REDLOG_DIR _REDLOG_HOST WSL_DISTRO_NAME REDLOG_EXTERNAL_SESSION REDLOG_TERMINAL REDLOG_TERMINAL_ID REDLOG_PAYLOAD_BUILDER
${transport === 'outbox'
    // Each event answered before the command goes on, so the session's
    // `printf 7 > "$RCF"` lands between the same two events as with curl.
    ? 'export REDLOG_OUTBOX_SYNC=1\nunset REDLOG_SENDER'
    // The prompt-time sender (curl) is what the fake curl stands in for; the
    // outbox sender that replaces it on the prompt is the other transport.
    : 'export REDLOG_SENDER=off'}
printf '%s\\n' 'unsetopt BG_NICE 2>/dev/null' 'PS1=' 'source "${hookDir()}/shell-zsh-hook.zsh"' > "$ZDOTDIR/.zshrc"
printf '%s\\n' 'PS1=' 'source "${hookDir()}/shell-bash-hook.sh"' > "$work/bashrc"
cat > "$work/cmds" <<'CMDS'
${lines.join('\n')}
CMDS
cd "$work"
${shellRun}
echo "@@WORK $work"
echo '@@OUT'; cat "$work/out"
# zsh leaves its last prompt without a newline.
echo; echo '@@END'
for f in $(ls "$CAP" | sort -n); do echo "@@POST $(cat "$CAP/$f")"; done
for f in $(ls "$HOME/.redlog/pending" 2>/dev/null | sort); do
  echo "@@SPOOL $(cat "$HOME/.redlog/pending/$f")"
  echo "@@MODE $(ls -l "$HOME/.redlog/pending/$f" | cut -c1-10)"
done
[ -d "$HOME/.redlog/pending" ] && echo "@@DIRMODE $(ls -ld "$HOME/.redlog/pending" | cut -c1-10)"
echo '@@EXEC'; cat "$EXECLOG"
`
}

interface Session {
  posts: unknown[]
  spool: unknown[]
  modes: string[]
  notices: string[]
  exec: string[]
  raw: string
}

/** Masks what differs between two runs of the same session, and nothing else.
 *  Ids keep their identity: the first id seen is C1 wherever it appears, so a
 *  command_end that names another command's id still shows. */
function normalise(text: string, work: string, ids: Map<string, string>): unknown {
  const value = JSON.parse(text)
  const id = (v: unknown): unknown => {
    if (typeof v !== 'string') return v
    if (!ids.has(v)) ids.set(v, `C${ids.size + 1}`)
    return ids.get(v)
  }
  const data = value.data ?? {}
  for (const k of ['source_timestamp', 'pid', 'duration_sec']) if (k in data) data[k] = `<${k}>`
  for (const k of ['command_id', 'session_id', 'terminalId']) if (k in data) data[k] = id(data[k])
  return JSON.parse(JSON.stringify(value).split(work).join('$WORK'))
}

async function runSession(shell: Shell, lines: string[], counting = false, relayIdentity?: RelayIdentity, transport: Transport = 'curl'): Promise<Session> {
  const r = await runInShell(target!, script(shell, lines, counting, relayIdentity, transport), { timeoutMs: 120_000 })
  const out = r.stdout
  const work = /^@@WORK (.*)$/m.exec(out)?.[1]
  expect(work, `harness did not finish: ${r.stderr.slice(0, 400)}`).toBeTruthy()
  const ids = new Map<string, string>()
  const lineOf = (tag: string): string[] =>
    out.split('\n').filter((l) => l.startsWith(`@@${tag} `)).map((l) => l.slice(tag.length + 3))
  const transcript = out.slice(out.indexOf('@@OUT\n') + 6, out.indexOf('\n@@END\n'))
  return {
    posts: lineOf('POST').map((t) => normalise(t, work!, ids)),
    spool: lineOf('SPOOL').map((t) => normalise(t, work!, ids)),
    modes: [...lineOf('MODE'), ...lineOf('DIRMODE')],
    // zsh draws `%` and a carriage return ahead of each prompt: what follows
    // the last `\r` is what the operator reads on that line.
    notices: transcript.split('\n').map((l) => l.split('\r').pop()!)
      .filter((l) => l.startsWith('[redlog]')),
    exec: out.slice(out.indexOf('@@EXEC\n') + 7).split('\n').filter(Boolean),
    raw: out + r.stderr
  }
}

async function checkRelayStarts(shell: Shell): Promise<void> {
  for (const identity of ['project', 'missing', 'empty', 'unreachable'] as const) {
    const label = `${shell}: ${identity} identity`
    // The same marker and probe run twice so neither needs classifying
    // inside the measured interval. Each marker records the probe's status.
    const mark = 'echo "probe-status:$?" >> "$EXECLOG"'
    const restore = `printf '%s' '${IDENTITY}' > "$HOME/.redlog/active-identity.json"`
    const lines = ['relay-probe', mark, 'relay-probe', mark]
    if (identity === 'missing') lines.push(restore, 'relay-probe', mark)
    const s = await runSession(shell, lines, false, identity)
    const intervals = s.exec.join('\n').split(/^probe-status:.*$/m)
    const probes = identity === 'missing' ? 3 : 2
    expect(s.exec.filter((line) => line.startsWith('probe-status:')), label)
      .toEqual(Array(probes).fill('probe-status:37'))

    const measured = intervals[1].split('\n')
    const count = (name: string): number => measured.filter((line) => line === name).length
    if (identity === 'project') {
      expect(count('python3 pty'), label).toBeGreaterThanOrEqual(1)
    } else {
      expect.soft(count('python3'), `${label}: ${measured.join(' ')}`).toBe(0)
      expect.soft(count(shell === 'zsh' ? 'mktemp relay' : 'mkdir relay'), label).toBe(0)
      expect(s.raw.match(/^probe-output\r?$/gm), label).toHaveLength(probes)
    }

    // The fake curl keeps one POST per invocation. The command IDs pair
    // those POSTs without counting the marker commands' own transport.
    const posts = s.posts as { data: { command: string; command_id: string; subtype: string } }[]
    const probePosts = posts.filter(({ data }) => data.command === 'relay-probe')
    const starts = probePosts.filter(({ data }) => data.subtype === 'command_start')
    expect(starts, label).toHaveLength(probes)
    for (const { data } of starts) {
      expect(probePosts.filter((post) => post.data.command_id === data.command_id).length, label)
        .toBeLessThanOrEqual(2)
    }
    if (identity === 'missing') expect(intervals[2], label).toContain('python3 pty')
  }
}

// The spool count was `find DIR -maxdepth 1 -name '*.json' | wc -l`; it is a
// glob now, and a glob answers to the operator's options. So: a dot file
// counts (find counted it), `X.JSON` does not (find is case-sensitive), and
// the operator's own case-insensitive globbing is on throughout and still on
// afterwards.
describeShell('the spool cap counts what find counted', () => {
  for (const shell of ['zsh', 'bash'] as const) {
    it(`${shell}: 5000 waiting stops the next event, 4999 lets it in, and no glob option leaks`, async () => {
      const setOpt = shell === 'zsh' ? 'setopt nocaseglob' : 'shopt -s nocaseglob'
      const showOpt = shell === 'zsh' ? '[[ -o nocaseglob ]] && echo OPT-KEPT' : 'shopt -q nocaseglob && echo OPT-KEPT'
      const run = await runInShell(target!, `
set -u
work=$(mktemp -d "\${TMPDIR:-/tmp}/redlog-cap.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/home/pending"
printf '#!/bin/sh\\ncat >/dev/null\\nexit 7\\n' > "$work/bin/curl"; chmod +x "$work/bin/curl"
printf 1 > "$work/home/api-port"; printf t > "$work/home/api-token"
printf '{"engagementId":"eng-1","operatorId":"op-1"}' > "$work/home/active-identity.json"
i=0; while [ $i -lt 4998 ]; do : > "$work/home/pending/$i.json"; i=$((i + 1)); done
: > "$work/home/pending/.hidden.json"; : > "$work/home/pending/UPPER.JSON"
cat > "$work/s" <<EOF
export PATH="$work/bin:\\$PATH" _REDLOG_DIR="$work/home" _REDLOG_HOST=127.0.0.1
unset WSL_DISTRO_NAME REDLOG_TERMINAL REDLOG_EXTERNAL_SESSION
source ${JSON.stringify(path.join(hookDir(), 'shell-common.sh'))}
${setOpt}
_redlog_send_event command_start one
_redlog_send_event command_start two
${showOpt}
EOF
${shell === 'zsh' ? 'zsh -f' : 'bash --norc'} "$work/s"
echo "WAITING=$(find "$work/home/pending" -maxdepth 1 -name '*.json' | wc -l | tr -d ' ')"
`, { timeoutMs: 120_000 })
      // 4998 + the dot file is 4999: the first event makes 5000, the second is refused.
      expect(run.stdout, run.stderr.slice(0, 400)).toContain('WAITING=5000')
      expect(run.stdout).toContain('OPT-KEPT')
    }, 150_000)
  }
})

describeShell('the shell hooks per command', () => {
  const sessions: Partial<Record<Shell, Session>> = {}

  beforeAll(async () => {
    for (const shell of ['zsh', 'bash'] as const) sessions[shell] = await runSession(shell, SESSION)
    const dump = process.env.REDLOG_SESSION_DUMP
    if (dump) {
      const strip = (s: Session): Omit<Session, 'raw' | 'exec'> =>
        ({ posts: s.posts, spool: s.spool, modes: s.modes, notices: s.notices })
      fs.writeFileSync(dump, JSON.stringify({ zsh: strip(sessions.zsh!), bash: strip(sessions.bash!) }, null, 2) + '\n')
    }
  }, 300_000)

  for (const shell of ['zsh', 'bash'] as const) {
    describe(shell, () => {
      it('sends the events it sent before, in the same order, with the same fields', () => {
        const s = sessions[shell]!
        expect(s.posts.length, s.raw.slice(-1500)).toBeGreaterThan(10)
        expect(s.posts).toEqual(golden[shell].posts)
      })

      it('spools the same files, owner-only, and says the same things', () => {
        const s = sessions[shell]!
        expect(s.spool.length, 'the session spools nothing, so this compares nothing').toBeGreaterThan(0)
        expect(s.spool).toEqual(golden[shell].spool)
        expect(s.modes).toEqual(golden[shell].modes)
        expect(s.notices).toEqual(golden[shell].notices)
      })

      it('starts no python3 for a command it has classified, and at most two curls a command', async () => {
        const warm = ['true', 'true']
        const steady = Array.from({ length: 12 }, () => 'true')
        // A marker between the two halves: everything after it is steady state.
        const s = await runSession(shell, [...warm, 'echo mark >> "$EXECLOG"', ...steady], true)
        const after = s.exec.slice(s.exec.findIndex((l) => l.startsWith('mark')) + 1)
        expect(after.length, s.raw.slice(-800)).toBeGreaterThan(0)
        const count = (name: string): number => after.filter((l) => l === name).length
        // The marker line itself is new to the class cache: one classify at most.
        expect(count('python3'), after.join(' ')).toBeLessThanOrEqual(1)
        expect(count('curl')).toBeLessThanOrEqual(2 * (steady.length + 1))
        // The recording check, the spool count and the temporary directories
        // are the shell's own now; a grep, find, wc or mktemp per command is
        // the regression.
        for (const name of ['grep', 'wc', 'mktemp']) expect(count(name), name).toBe(0)
        // One `find` is the relay-directory sweep the hook starts behind the
        // first prompt, once per shell, which can land after the marker.
        expect(count('find'), 'find').toBeLessThanOrEqual(1)

        await checkRelayStarts(shell)
      }, 120_000)
    })
  }
})

// #25: the hot path writes each event to the shell's outbox and a sender, one
// per shell, delivers it. The same session, through the sender, must send the
// same events, spool the same files and say the same things as the prompt-time
// sender did — the golden file above. REDLOG_OUTBOX_SYNC makes each event wait
// for the sender, so the session's changes to what "RedLog" answers land
// between the same two events; without it the order of effects is the same
// and only when they happen differs.
describeShell('the outbox sender, event for event', () => {
  const sessions: Partial<Record<Shell, Session>> = {}

  beforeAll(async () => {
    for (const shell of ['zsh', 'bash'] as const) {
      sessions[shell] = await runSession(shell, SESSION, false, undefined, 'outbox')
    }
  }, 300_000)

  for (const shell of ['zsh', 'bash'] as const) {
    describe(shell, () => {
      it('sends the events the prompt-time sender sent, in the same order', () => {
        const s = sessions[shell]!
        expect(s.posts.length, s.raw.slice(-1500)).toBeGreaterThan(10)
        expect(s.posts).toEqual(golden[shell].posts)
      })

      it('spools the same files, owner-only, and says the same things', () => {
        const s = sessions[shell]!
        expect(s.spool).toEqual(golden[shell].spool)
        expect(s.modes).toEqual(golden[shell].modes)
        expect(s.notices).toEqual(golden[shell].notices)
      })

      it('starts nothing per command: no python3, no curl, no date', async () => {
        const warm = ['true', 'true']
        const steady = Array.from({ length: 12 }, () => 'true')
        const s = await runSession(shell, [...warm, 'echo mark >> "$EXECLOG"', ...steady], true, undefined, 'outbox')
        const after = s.exec.slice(s.exec.findIndex((l) => l.startsWith('mark')) + 1)
        const count = (name: string): number => after.filter((l) => l === name).length
        // The marker line is new to the class cache: one classify at most.
        expect(count('python3'), after.join(' ')).toBeLessThanOrEqual(1)
        for (const name of ['curl', 'date', 'grep', 'wc', 'mktemp']) expect(count(name), name).toBe(0)
        expect(count('find'), 'find').toBeLessThanOrEqual(1)
      }, 120_000)
    })
  }
})
