#!/usr/bin/env node
// #25 — what the shell hook costs per command, as the operator feels it.
//
//   node scripts/measure-hook-hot-path.mjs [--n 200] [--shells zsh,bash=/bin/bash,...]
//        [--states recording,native,no-project,down-spool,down-no-project,stopped]
//        [--profile-n 100] [--no-profile] [--hooks <dir>] [--json <file>]
//
// Each (shell, state) pair is one interactive shell on a real pseudo-terminal,
// driven by test/helpers/zsh-pty.py, in a throwaway HOME. The figure is the
// driver's `prompt_ms`: from the line written to the pty until the next prompt
// is drawn, which is preexec + the command + precmd. A bare shell (no hook)
// run through the same driver is the baseline; what the hook adds is the
// difference. The first two commands of each shell are cold (the class cache,
// the tool report) and are not counted.
//
// States, each beside a stand-in for RedLog (a local HTTP listener):
//   recording        RedLog answers, a project is open; `true` is relayed
//   native           as recording, with `true` classed native by the overlay
//   no-project       RedLog answers 503, no active-identity.json
//   down-spool       nothing answers on the port, the identity is there
//                    (events go to ~/.redlog/pending)
//   down-no-project  nothing answers, no identity (events are dropped)
//   stopped          `redlog stop` in this terminal
//
// The profile pass runs the same shell again with every hook function and
// every external the hook starts (python3, curl, mktemp, rm, …) wrapped by a
// shell function that logs its wall time with EPOCHREALTIME. It needs that
// clock, so bash 3.2 gets counts only (each wrapper costs a little, so the
// profile is a breakdown, not the headline number). Nested functions overlap:
// `_redlog_send_event` includes the `curl` it runs.
//
// Prints tables; --json writes every sample. Not a test and not a gate: a
// shared machine's numbers move with its load, which is printed with them.
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const N = Number(opt('--n', '200'))
const PROFILE_N = Number(opt('--profile-n', '100'))
const PROFILE = !args.includes('--no-profile')
const HOOKS = path.resolve(opt('--hooks', path.join(root, 'hooks')))
const JSON_OUT = opt('--json', '')
const COLD = 2
const ALL_STATES = ['recording', 'native', 'no-project', 'down-spool', 'down-no-project', 'stopped']
const STATES = opt('--states', ALL_STATES.join(',')).split(',').filter(Boolean)
const DRIVER = path.join(root, 'test', 'helpers', 'zsh-pty.py')

function which(name) {
  const r = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}
function version(kind, bin) {
  const r = spawnSync(bin, ['-c', kind === 'zsh' ? 'echo $ZSH_VERSION' : 'echo $BASH_VERSION'], { encoding: 'utf8' })
  return r.stdout.trim()
}
// `zsh`, `bash=/path/to/bash`, `zsh=/path`: kind and interpreter.
const SHELLS = opt('--shells', 'zsh,bash=/bin/bash').split(',').filter(Boolean).map((spec) => {
  const [kind, bin] = spec.split('=')
  const exe = bin || which(kind)
  return { kind, bin: exe, label: `${kind} ${version(kind, exe)}` }
})

const TOKEN = 'perf-token'
async function collector({ reject = false } = {}) {
  let posts = 0
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/api/health')) { res.writeHead(200).end('{"ok":true,"projectOpen":true}'); return }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end('{}'); return }
    if (req.url?.startsWith('/api/recording')) { res.writeHead(200).end('{"recording":true}'); return }
    if (req.url?.startsWith('/api/whoami')) { res.writeHead(200).end('{"operator":null,"engagementId":null}'); return }
    if (req.url?.startsWith('/api/events') && req.method === 'POST') {
      req.resume()
      req.on('end', () => { posts++; res.writeHead(reject ? 503 : 201).end(reject ? '{}' : '{"ok":true}') })
      return
    }
    res.writeHead(404).end('{}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: server.address().port, posts: () => posts, close: () => new Promise((r) => server.close(() => r())) }
}

const IDENTITY = { engagementId: 'perf', operatorId: 'operator' }

// Logged by the profile wrappers: `<name> <start> <end>` with EPOCHREALTIME,
// or `<name>` alone where the shell has no such clock.
const WRAP_FUNCS = [
  '_redlog_preexec', '_redlog_precmd', '_redlog_debug_trap', '_redlog_trace_command', '_redlog_prompt_command',
  '_redlog_check_project', '_redlog_is_recording', '_redlog_is_running', '_redlog_terminal_allowed',
  '_redlog_class_of', '_redlog_has_project', '_redlog_divert', '_redlog_send_event', '_redlog_send_command_end',
  '_redlog_build_payload_fast', '_redlog_post', '_redlog_take_scope_reply', '_redlog_warn_unsaved',
  '_redlog_count_waiting', '_redlog_current_line', '_redlog_history_number', '_redlog_report_tools',
  '_redlog_json_escape', '_redlog_mint_command_id', '_redlog_record_untraced_line'
]
const WRAP_EXTERNALS = ['curl', 'mktemp', 'rm', 'mkdir', 'mkfifo', 'date', 'mv', 'chmod', 'cat', 'kill']

function profileRc(kind) {
  const funcs = WRAP_FUNCS.join(' ')
  const ext = WRAP_EXTERNALS.join(' ')
  if (kind === 'zsh') {
    return `
zmodload zsh/datetime
_RLP_PY=$(command -v python3)
_rlp_set() { return $1 }
for _rlp_f in ${funcs}; do
  (( $+functions[$_rlp_f] )) || continue
  functions[_rlp_orig_$_rlp_f]=$functions[$_rlp_f]
  functions[$_rlp_f]="local _rlp_s=\\$? _rlp_t=\\$EPOCHREALTIME _rlp_rc; _rlp_set \\$_rlp_s; _rlp_orig_$_rlp_f \\"\\$@\\"; _rlp_rc=\\$?; print -r -- \\"$_rlp_f \\$_rlp_t \\$EPOCHREALTIME\\" >>| \\$RLP_LOG; return \\$_rlp_rc"
done
for _rlp_f in ${ext}; do
  functions[$_rlp_f]="local _rlp_t=\\$EPOCHREALTIME _rlp_rc; command $_rlp_f \\"\\$@\\"; _rlp_rc=\\$?; print -r -- \\"x:$_rlp_f \\$_rlp_t \\$EPOCHREALTIME\\" >>| \\$RLP_LOG; return \\$_rlp_rc"
done
python3() { [[ \${2:-} == pty ]] && exec $_RLP_PY "$@"; local _rlp_t=$EPOCHREALTIME _rlp_rc; command python3 "$@"; _rlp_rc=$?; print -r -- "x:python3:\${2:-} $_rlp_t $EPOCHREALTIME" >>| $RLP_LOG; return $_rlp_rc }
unset _rlp_f
`
  }
  // bash: with EPOCHREALTIME (5.x) times, without it (3.2) names only.
  return `
_RLP_PY=$(command -v python3)
_rlp_set() { return $1; }
if [[ -n "\${EPOCHREALTIME:-}" ]]; then _rlp_now='$EPOCHREALTIME'; else _rlp_now=''; fi
for _rlp_f in ${funcs}; do
  declare -F "$_rlp_f" >/dev/null || continue
  eval "_rlp_orig_$(declare -f "$_rlp_f")"
  eval "$_rlp_f() { local _rlp_s=\\$? _rlp_t=$_rlp_now _rlp_rc; _rlp_set \\$_rlp_s; _rlp_orig_$_rlp_f \\"\\$@\\"; _rlp_rc=\\$?; printf '%s %s %s\\\\n' $_rlp_f \\"\\$_rlp_t\\" \\"$_rlp_now\\" >> \\"\\$RLP_LOG\\"; return \\$_rlp_rc; }"
done
for _rlp_f in ${ext}; do
  eval "$_rlp_f() { local _rlp_t=$_rlp_now _rlp_rc; command $_rlp_f \\"\\$@\\"; _rlp_rc=\\$?; printf '%s %s %s\\\\n' x:$_rlp_f \\"\\$_rlp_t\\" \\"$_rlp_now\\" >> \\"\\$RLP_LOG\\"; return \\$_rlp_rc; }"
done
python3() { if [[ \${2:-} == pty ]]; then exec "$_RLP_PY" "$@"; fi; local _rlp_t=\${EPOCHREALTIME:-} _rlp_rc _rlp_a=\${2:-}; command python3 "$@"; _rlp_rc=$?; printf '%s %s %s\\n' "x:python3:$_rlp_a" "$_rlp_t" "\${EPOCHREALTIME:-}" >> "$RLP_LOG"; return $_rlp_rc; }
unset _rlp_f
`
}

function rcFor(shell, state, { hooked, profile }) {
  if (!hooked) return ''
  const file = shell.kind === 'zsh' ? 'shell-zsh-hook.zsh' : 'shell-bash-hook.sh'
  const lines = []
  if (state === 'native') lines.push(`printf '%s' '{"native":["true"]}' > "$HOME/.redlog/command-class.json"`)
  lines.push(`source ${JSON.stringify(path.join(HOOKS, file))}`)
  if (state === 'stopped') lines.push('redlog stop >/dev/null 2>&1')
  if (profile) lines.push(profileRc(shell.kind))
  return lines.join('\n')
}

function drive(job) {
  return new Promise((resolve) => {
    const child = spawn('python3', [DRIVER], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => { stdout += c })
    child.stderr.on('data', (c) => { stderr += c })
    child.on('close', () => {
      try { resolve(JSON.parse(stdout)) } catch { resolve({ ok: false, error: `driver: ${stderr.slice(0, 400)}`, steps: [] }) }
    })
    child.stdin.end(JSON.stringify(job))
  })
}

const sorted = (xs) => [...xs].sort((a, b) => a - b)
const pct = (xs, p) => { const s = sorted(xs); return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)] : NaN }
const f1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : '-').padStart(7)

async function run(shell, state, n, { hooked, profile, ports }) {
  const portFor = { recording: ports.ok, native: ports.ok, stopped: ports.ok, 'no-project': ports.reject, 'down-spool': ports.closed, 'down-no-project': ports.closed }
  const identityFor = { 'no-project': null, 'down-no-project': null }
  const log = profile ? path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rlp-')), 'log') : ''
  if (log) fs.writeFileSync(log, '')
  const job = {
    rc: rcFor(shell, state, { hooked, profile }),
    shell_kind: shell.kind === 'zsh' ? undefined : 'bash',
    shell: shell.bin,
    commands: Array.from({ length: n + COLD }, () => 'true'),
    timeout_s: 30,
    settle_s: 0.02,
    env: log ? { RLP_LOG: log } : {},
    redlog: hooked ? { port: portFor[state], token: TOKEN, identity: state in identityFor ? identityFor[state] : IDENTITY } : undefined
  }
  const report = await drive(job)
  if (!report.ok) throw new Error(`${shell.label} ${state}${hooked ? '' : ' (bare)'}: ${report.error}\n${(report.transcript || '').slice(-800)}`)
  const ms = report.steps.slice(COLD).map((s) => s.prompt_ms)
  let lines = []
  if (log) {
    lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
    fs.rmSync(path.dirname(log), { recursive: true, force: true })
  }
  return { ms, lines, transcript: report.transcript }
}

// Per name: calls per command and wall ms per command, over the commands after
// the cold ones. A line's command is found by the top-level hook entries.
function breakdown(lines, n) {
  const num = (v) => (v ? Number(v) : NaN)
  const entries = lines.map((l) => { const [name, a, b] = l.split(' '); return { name, start: num(a), end: num(b) } })
  const tops = entries.filter((e) => e.name === '_redlog_preexec' || e.name === '_redlog_trace_command')
    .map((e) => e.start).filter(Number.isFinite).sort((a, b) => a - b)
  const from = tops.length > COLD ? tops[COLD] : -Infinity
  const timed = entries.some((e) => Number.isFinite(e.start))
  const rows = new Map()
  for (const e of entries) {
    if (timed && !(e.start >= from - 1e-6)) continue
    const r = rows.get(e.name) ?? { calls: 0, ms: 0 }
    r.calls++
    if (timed && Number.isFinite(e.end)) r.ms += (e.end - e.start) * 1000
    rows.set(e.name, r)
  }
  const commands = timed ? n : n + COLD
  return [...rows.entries()].map(([name, r]) => ({ name, perCmd: r.calls / commands, msPerCmd: timed ? r.ms / commands : NaN }))
    .sort((a, b) => (b.msPerCmd - a.msPerCmd) || (b.perCmd - a.perCmd))
}

function micro(closedPort) {
  const zsh = which('zsh')
  const relay = path.join(HOOKS, 'redlog-relay.py')
  const script = `
zmodload zsh/datetime
t() { local label=$1 i s; shift; local -a xs; for i in {1..30}; do s=$EPOCHREALTIME; eval "$@" >/dev/null 2>&1; xs+=$(( (EPOCHREALTIME - s) * 1000 )); done; xs=(\${(n)xs}); printf '%-44s p50 %6.1f  p95 %6.1f\\n' "$label" $xs[15] $xs[29]; }
t 'fork+exec /usr/bin/true' /usr/bin/true
t 'python3 -c pass' python3 -c pass
t 'python3 -I -S -c pass' python3 -I -S -c pass
t 'python3 redlog-relay.py classify (one line)' python3 ${JSON.stringify(relay)} classify --home "$HOME" --command-line true --shell /bin/zsh -- true
t 'curl POST to a port that does not answer' curl --noproxy '*' -sf -X POST --data-binary x --connect-timeout 1 --max-time 1 http://127.0.0.1:${closedPort}/api/events
t 'mktemp -d + rm -rf' 'd=$(mktemp -d "\${TMPDIR:-/tmp}/rlp.XXXXXX"); rm -rf "$d"'
t 'printf >> file (append, builtin)' 'printf "%s\\n" x >> "\${TMPDIR:-/tmp}/rlp-append"'
`
  const r = spawnSync(zsh, ['-f', '-c', script], { encoding: 'utf8' })
  return r.stdout + r.stderr
}

async function curlMicro(port) {
  const zsh = which('zsh')
  const script = `
zmodload zsh/datetime
local -a xs; for i in {1..30}; do s=$EPOCHREALTIME; curl --noproxy '*' -sf -X POST -H 'Authorization: Bearer ${TOKEN}' --data-binary '{"agent_type":"shell","data":{}}' --connect-timeout 1 --max-time 2 http://127.0.0.1:${port}/api/events >/dev/null 2>&1; xs+=$(( (EPOCHREALTIME - s) * 1000 )); done
xs=(\${(n)xs}); printf '%-44s p50 %6.1f  p95 %6.1f\\n' 'curl POST to a listener (201)' $xs[15] $xs[29]`
  return new Promise((resolve) => {
    const child = spawn(zsh, ['-f', '-c', script])
    let out = ''
    child.stdout.on('data', (c) => { out += c })
    child.on('close', () => resolve(out))
  })
}

async function main() {
  const ok = await collector()
  const reject = await collector({ reject: true })
  // A port that is bound and not listening. On macOS a connect to it is not
  // refused: it waits out curl's timeout, as a stale port does on Windows
  // (#25), so the `down-*` states measure a RedLog that does not answer, the
  // worst case. Holding it also keeps another process from taking the port
  // (a freed port was picked up by something that never answered).
  const holder = spawn('python3', ['-c', 'import socket,sys\ns=socket.socket()\ns.bind(("127.0.0.1",0))\nprint(s.getsockname()[1],flush=True)\nsys.stdin.read()'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = await new Promise((resolve) => holder.stdout.once('data', (c) => resolve(Number(String(c).trim()))))
  const ports = { ok: ok.port, reject: reject.port, closed }
  const results = []
  const load = () => os.loadavg().map((x) => x.toFixed(1)).join(' ')
  console.log(`# hook hot path, ${os.type()} ${os.release()} ${os.arch()}, ${os.cpus().length} cpus, n=${N} per cell, hooks ${HOOKS}`)
  console.log(`# load average at start: ${load()}`)
  console.log('\n## micro (30 runs each, zsh -f, EPOCHREALTIME)')
  console.log(micro(closed) + (await curlMicro(ok.port)))

  for (const shell of SHELLS) {
    const bare = await run(shell, 'recording', N, { hooked: false, profile: false, ports })
    const bareP50 = pct(bare.ms, 0.5)
    const bareP95 = pct(bare.ms, 0.95)
    console.log(`\n## ${shell.label} (${shell.bin}) — prompt_ms per command; bare p50 ${bareP50.toFixed(1)} p95 ${bareP95.toFixed(1)}`)
    console.log('state              n     p50     p95     max   +p50    +p95   load')
    results.push({ shell: shell.label, state: 'bare', ms: bare.ms })
    for (const state of STATES) {
      const r = await run(shell, state, N, { hooked: true, profile: false, ports })
      results.push({ shell: shell.label, state, ms: r.ms })
      console.log(`${state.padEnd(16)} ${String(r.ms.length).padStart(4)} ${f1(pct(r.ms, 0.5))} ${f1(pct(r.ms, 0.95))} ${f1(Math.max(...r.ms))} ${f1(pct(r.ms, 0.5) - bareP50)} ${f1(pct(r.ms, 0.95) - bareP95)}   ${load()}`)
    }
    if (!PROFILE) continue
    for (const state of STATES) {
      const r = await run(shell, state, PROFILE_N, { hooked: true, profile: true, ports })
      const rows = breakdown(r.lines, PROFILE_N)
      results.push({ shell: shell.label, state, profile: rows, profiledMs: r.ms })
      console.log(`\n### ${shell.label} ${state}: breakdown, n=${PROFILE_N} (wrapped; p50 with wrappers ${pct(r.ms, 0.5).toFixed(1)})`)
      console.log('step                              calls/cmd   ms/cmd')
      for (const row of rows) console.log(`${row.name.padEnd(34)} ${row.perCmd.toFixed(2).padStart(8)} ${f1(row.msPerCmd)}`)
    }
  }
  console.log(`\n# load average at end: ${load()}`)
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ platform: `${os.type()} ${os.release()} ${os.arch()}`, n: N, results }, null, 1))
  await ok.close()
  await reject.close()
  holder.stdin.end()
}

main().catch((e) => { console.error(e); process.exit(1) })
