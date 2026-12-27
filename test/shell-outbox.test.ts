import { describe, it, expect } from 'vitest'
import { findShellTarget, runInShell, hookPath, type ShellTarget } from './helpers/zsh-pty'

// #25. On the prompt the hook appends each event to this shell's outbox and
// a sender, one per shell (`redlog-relay.py sender`), delivers it. These are
// the promises the prompt-time sender kept and the outbox must keep too:
// every event reaches RedLog in the order it was written; an event RedLog
// cannot take is kept in `pending/` as before; a sender that dies, or a shell
// that dies with its sender, loses nothing. The session-level comparison with
// the prompt-time sender is in shell-hook-overhead.test.ts.

const target: ShellTarget | null = findShellTarget()
const describeShell = target ? describe : describe.skip

// A listener that stands in for RedLog: each POST body is one line of
// $work/posts.jsonl, in the order received. With "$work/down" present it
// drops the connection unanswered instead.
const SERVER = `import http.server, os, socket, socketserver, sys
work = sys.argv[1]
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a):
        pass
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        if os.path.exists(os.path.join(work, 'down')):
            self.close_connection = True
            self.connection.shutdown(socket.SHUT_RDWR)
            return
        with open(os.path.join(work, 'posts.jsonl'), 'ab') as fh:
            fh.write(body.replace(b'\\n', b' ') + b'\\n')
        self.send_response(201)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'{}')
class Server(http.server.ThreadingHTTPServer):
    # HTTPServer.server_bind asks DNS for the host's full name, which took
    # tens of seconds on CI's macOS runners.
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = '127.0.0.1', self.server_address[1]
server = Server(('127.0.0.1', 0), H)
open(os.path.join(work, 'port.part'), 'w').write(str(server.server_address[1]))
os.replace(os.path.join(work, 'port.part'), os.path.join(work, 'port'))
server.serve_forever()
`

// What RedLog received, one `subtype command` per line.
const READ_POSTS = `python3 - "$work/posts.jsonl" <<'PY'
import json, sys
try:
    rows = [json.loads(l)['data'] for l in open(sys.argv[1]) if l.strip()]
except OSError:
    rows = []
for r in rows:
    print('POST', r['subtype'], r['command'])
PY`

/** `identityAtLoad: false` writes the identity only after the hook is
 *  sourced, so the shell did not load with a project open. */
function prelude(opts: { identityAtLoad?: boolean } = {}): string {
  const ident = `printf '{"engagementId":"eng-1","operatorId":"op-1"}' > "$HOME/.redlog/active-identity.json"`
  return `
set -u
work=$(mktemp -d)
mkdir -p "$work/home/.redlog"
export HOME="$work/home"
unset _REDLOG_DIR _REDLOG_HOST WSL_DISTRO_NAME REDLOG_EXTERNAL_SESSION REDLOG_TERMINAL REDLOG_TERMINAL_ID REDLOG_SENDER REDLOG_OUTBOX_SYNC
cat > "$work/server.py" <<'SERVER'
${SERVER}SERVER
python3 "$work/server.py" "$work" &
srv=$!
trap 'kill $srv 2>/dev/null; rm -rf "$work"' EXIT
i=0; while [ ! -s "$work/port" ] && [ $i -lt 500 ]; do sleep 0.02; i=$((i + 1)); done
cat "$work/port" > "$HOME/.redlog/api-port"
printf 'test-token' > "$HOME/.redlog/api-token"
${opts.identityAtLoad === false ? '' : ident}
_redlog_adapter_dir=${hookPath(target!, '')}
source ${hookPath(target!, 'shell-common.sh')}
_redlog_mark_recording_at_load 2>/dev/null
${opts.identityAtLoad === false ? ident : ''}
_redlog_outbox_spawn && _redlog_outbox_await && echo SENDER-UP
`
}

function posts(stdout: string): string[] {
  return stdout.split('\n').filter((l) => l.startsWith('POST ')).map((l) => l.slice(5))
}

describeShell('the outbox and its sender', () => {
  it('delivers every event, in the order it was written', async () => {
    const run = await runInShell(target!, `${prelude()}
for i in $(seq 1 60); do _redlog_send_event command_start "step $i"; done
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED
${READ_POSTS}
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('SENDER-UP')
    expect(run.stdout).toContain('DRAINED')
    expect(posts(run.stdout)).toEqual(Array.from({ length: 60 }, (_, i) => `command_start step ${i + 1}`))
  }, 120_000)

  it('keeps in pending/, owner-only, what RedLog does not answer, and says nothing', async () => {
    const run = await runInShell(target!, `${prelude()}
: > "$work/down"
_redlog_send_event command_start 'nmap -sV 10.0.0.5'
_redlog_send_event command_end 'nmap -sV 10.0.0.5' '{"exit_code":0}'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED
_redlog_warn_unsaved
python3 - "$HOME/.redlog" <<'PY'
import glob, json, os, stat, sys
files = sorted(glob.glob(sys.argv[1] + '/pending/*.json'), key=os.path.getmtime)
print('WAITING', len(files))
for f in files:
    print('MODE', oct(stat.S_IMODE(os.stat(f).st_mode)))
    d = json.load(open(f))
    print('KEPT', d['data']['subtype'], d['data']['command'], d.get('_identity', {}).get('engagementId'))
print('DIRMODE', oct(stat.S_IMODE(os.stat(sys.argv[1] + '/outbox').st_mode)))
PY
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('DRAINED')
    expect(run.stdout).toContain('WAITING 2')
    expect(run.stdout).not.toMatch(/^MODE 0o(?!600$)/m)
    expect(run.stdout).toContain('KEPT command_start nmap -sV 10.0.0.5 eng-1')
    expect(run.stdout).toContain('KEPT command_end nmap -sV 10.0.0.5 eng-1')
    expect(run.stdout).toContain('DIRMODE 0o700')
    expect(run.stderr).not.toContain('[redlog]')
  }, 120_000)

  // Only a delivery counts as recording: the sender marks `<base>.live` the
  // first time RedLog takes an event, and until then a drop is not said
  // (owner, 2026-12-27). Kept in pending/ is not a delivery.
  it('a drop is said only after this terminal has delivered an event', async () => {
    const run = await runInShell(target!, `${prelude({ identityAtLoad: false })}
_redlog_is_recording() { return 0; }
rm -f "$HOME/.redlog/active-identity.json"
: > "$work/down"
_redlog_send_event command_start 'never-delivered'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED-1
_redlog_warn_unsaved 2>&1
echo MARK-1
rm -f "$work/down"
_redlog_send_event command_start 'delivered'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED-2
_redlog_warn_unsaved 2>&1
echo MARK-2
: > "$work/down"
_redlog_send_event command_start 'dropped-after'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED-3
_redlog_warn_unsaved 2>&1
echo MARK-3
`, { timeoutMs: 90_000 })
    const out = run.stdout
    expect(out, run.stderr.slice(0, 600)).toContain('DRAINED-3')
    const first = out.slice(0, out.indexOf('MARK-1'))
    const second = out.slice(out.indexOf('MARK-1'), out.indexOf('MARK-2'))
    const third = out.slice(out.indexOf('MARK-2'), out.indexOf('MARK-3'))
    expect(first, out).not.toContain('[redlog]')
    expect(second, out).not.toContain('[redlog]')
    expect(third, out).toContain('[redlog] RedLog is not reachable; this terminal is not being recorded')
  }, 120_000)

  it('an event kept in pending/ is not a delivery: a later drop is not said', async () => {
    const run = await runInShell(target!, `${prelude({ identityAtLoad: false })}
_redlog_is_recording() { return 0; }
: > "$work/down"
_redlog_send_event command_start 'kept'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED-1
rm -f "$HOME/.redlog/active-identity.json"
_redlog_send_event command_start 'dropped'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED-2
_redlog_warn_unsaved 2>&1
echo "LIVE $([ -e "$_REDLOG_OUTBOX.live" ] && echo yes || echo no)"
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('DRAINED-2')
    expect(run.stdout).toContain('LIVE no')
    expect(run.stdout).not.toContain('[redlog]')
    expect(run.stderr).not.toContain('[redlog]')
  }, 120_000)

  it('loaded with RedLog running and a project open: a drop before any delivery is said', async () => {
    const run = await runInShell(target!, `${prelude()}
_redlog_is_recording() { return 0; }
rm -f "$HOME/.redlog/active-identity.json"
: > "$work/down"
_redlog_send_event command_start 'dropped-first'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED
_redlog_warn_unsaved 2>&1
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('DRAINED')
    expect(run.stdout).toContain('[redlog] RedLog is not reachable; this terminal is not being recorded')
  }, 120_000)

  it('a sender killed mid-session is started again and loses nothing', async () => {
    const run = await runInShell(target!, `${prelude()}
for i in 1 2 3; do _redlog_send_event command_start "before $i"; done
kill -9 "$_REDLOG_SENDER_PID"; old=$_REDLOG_SENDER_PID
sleep 0.2
for i in 1 2 3; do _redlog_send_event command_start "after $i"; done
_redlog_outbox_poll
[ "$_REDLOG_SENDER_PID" != "$old" ] && echo RESTARTED
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED
sed 's/^/NOTE /' "$HOME/.redlog/outbox/sender-restarts.txt"
${READ_POSTS}
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('RESTARTED')
    // One line for the restart, numbers only: a slow prompt can be traced to it.
    const notes = run.stdout.split('\n').filter((l) => l.startsWith('NOTE '))
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatch(/^NOTE \d+ shell=\d+ restart=1 sender=\d+ seq=6 acked=\d+$/)
    expect(run.stdout).toContain('DRAINED')
    // At least once: a frame sent just before the kill, whose status was not
    // yet written, is sent again. Nothing is missing and the order holds.
    const seen = [...new Set(posts(run.stdout))]
    expect(seen).toEqual(['before 1', 'before 2', 'before 3', 'after 1', 'after 2', 'after 3'].map((c) => `command_start ${c}`))
  }, 120_000)

  it('a shell that died with its sender is drained by the next shell', async () => {
    const run = await runInShell(target!, `${prelude()}
# The first shell: its sender is killed with it, after three events written
# and none sent.
bash -c '
  _redlog_adapter_dir=$1; source "$1/shell-common.sh"
  : > "$2/down"
  _redlog_outbox_spawn && _redlog_outbox_await || exit 1
  kill -9 "$_REDLOG_SENDER_PID"
  for i in 1 2 3; do _redlog_send_event command_start "orphan $i"; done
  kill -9 $$
' bash "$_redlog_adapter_dir" "$work"
rm -f "$work/down"
# The next shell's background sweep.
_redlog_sweep_outboxes
i=0; while [ "$(grep -c orphan "$work/posts.jsonl" 2>/dev/null || echo 0)" -lt 3 ] && [ $i -lt 300 ]; do sleep 0.05; i=$((i + 1)); done
sleep 0.5
${READ_POSTS}
ls "$HOME/.redlog/outbox" | grep -v "^$$\\." | grep -c . || true
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('SENDER-UP')
    expect(posts(run.stdout)).toEqual(['command_start orphan 1', 'command_start orphan 2', 'command_start orphan 3'])
    // The drained outbox is removed: only this shell's own is left.
    expect(run.stdout.trim().split('\n').at(-1)).toBe('0')
  }, 120_000)

  it('bytes that are not a frame are skipped, and the frames after them still delivered', async () => {
    const run = await runInShell(target!, `${prelude()}
_redlog_send_event command_start 'first'
printf '@RL1 3 9999\\ngarbage that is not a frame\\n' >> "$_REDLOG_OUTBOX_FILE"
_redlog_send_event command_start 'second'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED
${READ_POSTS}
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('DRAINED')
    expect(posts(run.stdout)).toEqual(['command_start first', 'command_start second'])
  }, 120_000)

  it('posts to 127.0.0.1 only, whatever _REDLOG_HOST or --host says', async () => {
    // The sender carries the Bearer token. An inherited or direnv
    // _REDLOG_HOST, or a shell on the first version of these hooks that still
    // passes --host, must not send it anywhere but loopback.
    const run = await runInShell(target!, `${prelude().replace('_redlog_outbox_spawn &&', 'export _REDLOG_HOST=10.0.0.1; _redlog_outbox_spawn &&')}
_redlog_send_event command_start 'from the env'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED-ENV
kill "$_REDLOG_SENDER_PID" 2>/dev/null
i=0; while kill -0 "$_REDLOG_SENDER_PID" 2>/dev/null && [ $i -lt 250 ]; do sleep 0.02; i=$((i + 1)); done
python3 "$_REDLOG_RELAY" sender --spool "$_REDLOG_OUTBOX" --redlog-dir "$HOME/.redlog" --owner $$ --host 10.0.0.1 </dev/null >/dev/null 2>&1 &
_REDLOG_SENDER_PID=$!
_redlog_send_event command_start 'from the flag'
_redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 1000 && echo DRAINED-FLAG
ls "$HOME/.redlog/pending" 2>/dev/null | grep -c . | sed 's/^/PENDING /'
${READ_POSTS}
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('SENDER-UP')
    expect(run.stdout).toContain('DRAINED-ENV')
    expect(run.stdout).toContain('DRAINED-FLAG')
    expect(run.stdout).toContain('PENDING 0')
    expect(posts(run.stdout)).toEqual(['command_start from the env', 'command_start from the flag'])
  }, 120_000)

  it('REDLOG_SENDER=off starts no sender and sends on the prompt', async () => {
    const run = await runInShell(target!, `${prelude().replace('_redlog_outbox_spawn &&', 'REDLOG_SENDER=off; _redlog_outbox_spawn &&')}
[ -z "$_REDLOG_OUTBOX" ] && echo NO-OUTBOX
_redlog_send_event command_start 'direct'
${READ_POSTS}
`, { timeoutMs: 90_000 })
    expect(run.stdout, run.stderr.slice(0, 600)).toContain('NO-OUTBOX')
    expect(run.stdout).not.toContain('SENDER-UP')
    expect(posts(run.stdout)).toEqual(['command_start direct'])
  }, 120_000)
})
