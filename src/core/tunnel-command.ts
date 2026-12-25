// Which tunnels a recorded command line opens (#176).
//
// Read from the command line only: the tool, the direction, and the endpoints
// exactly as they were typed. RedLog does not watch sockets, so this never says
// a tunnel carried traffic or was reachable; it says what the operator ran.
// Nothing is stored: the Timeline and the Inspector read it from the command
// rows they already show.
//
// Recognised:
//   ssh       -L / -R / -D, grouped (`-fNL 8080:h:80`), attached (`-L8080:h:80`),
//             and `-o LocalForward|RemoteForward|DynamicForward`; `-f` and
//             `-o ForkAfterAuthentication=yes` put it in the background
//   chisel    `server` and `client <server> <remote>...` (`R:` is reverse)
//   ligolo-ng `agent -connect|-bind`, `proxy` with one of its own options;
//             `ligolo` and `ligolo-ng` are read as the agent, and need
//             `-connect` or `-bind`
//   socat     two TCP addresses, at least one a listener, or two connects
//   sshuttle  `-r <host> <subnet>...`; `-D` puts it in the background
// Refused, so nothing is claimed for the line: anything `recordedCommands`
// cannot read (a variable, a substitution, `~`, PowerShell's `&` background or
// `--%`), an option the tool's table does not know, `ssh -O` (a control
// request to a running master), and `-h`/`-version`-style requests.

import { programOf, recordedCommands } from './shell-words'

export type TunnelTool = 'ssh' | 'chisel' | 'ligolo-ng' | 'socat' | 'sshuttle'

/** `local`: listens on the machine the command ran on. `remote`: asks the far
 *  side to listen. `dynamic` / `remote-dynamic`: a SOCKS listener on that side.
 *  `server`, `agent`, `proxy`: the tool's own role. `listen` and `relay`:
 *  socat with one listener, or with none or two. `routes`: sshuttle. */
export type TunnelKind =
  | 'local' | 'remote' | 'dynamic' | 'remote-dynamic'
  | 'server' | 'agent' | 'proxy' | 'listen' | 'relay' | 'routes'

export interface TunnelFact {
  tool: TunnelTool
  kind: TunnelKind
  /** The option or address as written, e.g. `-L 8080:10.0.0.5:80`. */
  spec: string
  /** Where it listens, as written; null when the line does not say. */
  listen: string | null
  /** Where it forwards to, as written; null when the line does not say. */
  target: string | null
  /** The host it goes through, as written: ssh destination, chisel server,
   *  ligolo `-connect`, sshuttle `-r`. */
  via: string | null
  /** The tool was told to keep running after the shell got its prompt back
   *  (`-f`, `-D`, a POSIX `&`): the command's end is not the tunnel's end. */
  background: boolean
}

/** The tunnels a recorded command line opens, in the order typed. Empty when
 *  it opens none, or when any part of the line cannot be read literally.
 *  `shell` is the row's `data.shell`: it decides the syntax. */
export function tunnelsInCommand(command: unknown, shell: unknown): TunnelFact[] {
  if (typeof command !== 'string' || command.trim() === '') return []
  const commands = recordedCommands(command, shell)
  if (!commands) return []
  const out: TunnelFact[] = []
  for (const { words, background } of commands) {
    const facts = readCommand(words)
    if (facts === null) return []
    for (const fact of facts) out.push(background ? { ...fact, background: true } : fact)
  }
  return out
}

/** Every program name `tunnelsInCommand` reads contains one of these
 *  (`sshuttle` and the ligolo-ng names included), so a line without any of
 *  them opens no tunnel. A coarse filter for a reader that cannot afford to
 *  parse every command line. */
export const TUNNEL_PROGRAM_WORDS = ['ssh', 'chisel', 'socat', 'agent', 'proxy', 'ligolo'] as const

/** One simple command's tunnels; null when it is a tunnel tool used in a way
 *  this reader does not know, which refuses the whole line. */
function readCommand(words: string[]): TunnelFact[] | null {
  const program = programOf(words[0] ?? '')
  if (program === 'ssh') return ssh(words)
  if (program === 'chisel') return chisel(words)
  if (program === 'socat') return socat(words)
  if (program === 'sshuttle') return sshuttle(words)
  if (/^(?:ligolo(?:-ng)?[-_])?agent$/.test(program)) return ligoloAgent(words, program !== 'agent')
  // The bare names are ligolo's own, so a use this reader does not know
  // refuses the line, as `ligolo-agent` does.
  if (program === 'ligolo' || program === 'ligolo-ng') return ligoloAgent(words, true)
  if (/^(?:ligolo(?:-ng)?[-_])?proxy$/.test(program)) return ligoloProxy(words, program !== 'proxy')
  return []
}

// ---- endpoints -------------------------------------------------------------

/** `a:b:[::1]:c` into its colon-separated fields, keeping `[…]` whole. */
function fields(spec: string): string[] {
  const out: string[] = []
  let current = '', bracket = false
  for (const c of spec) {
    if (c === '[') bracket = true
    else if (c === ']') bracket = false
    if (c === ':' && !bracket) { out.push(current); current = '' } else current += c
  }
  out.push(current)
  return out
}

const PORT = /^\d{1,5}$/

/** `[bind:]port:host:hostport` and the socket forms, split into the listen
 *  side and the target side as written. Null sides when the split is not
 *  plain from the text. */
function forwardSides(spec: string): { listen: string | null; target: string | null } {
  const f = fields(spec)
  if (f.some((x) => x === '')) return { listen: null, target: null }
  if (f.length >= 3 && PORT.test(f[f.length - 1])) {
    return { listen: f.slice(0, -2).join(':'), target: f.slice(-2).join(':') }
  }
  // `port:/remote/socket`, `/local/socket:/remote/socket`.
  if (f.length === 2 && (f[1].startsWith('/') || f[0].startsWith('/'))) return { listen: f[0], target: f[1] }
  return { listen: null, target: null }
}

/** `[bind:]port` only. */
const isListenOnly = (spec: string): boolean => {
  const f = fields(spec)
  return (f.length === 1 || f.length === 2) && PORT.test(f[f.length - 1]) && f.every((x) => x !== '')
}

// ---- ssh -------------------------------------------------------------------

const SSH_SWITCHES = '46AaCfGgKkMNnqsTtVvXxYy'
const SSH_VALUES = 'BbcDEeFIiJLlmOoPpQRSWw'

function ssh(words: string[]): TunnelFact[] | null {
  const facts: Omit<TunnelFact, 'via' | 'background'>[] = []
  let background = false
  let destination: string | null = null
  let i = 1
  const forward = (flag: 'L' | 'R' | 'D', spec: string, written: string): boolean => {
    if (flag === 'D') {
      if (!isListenOnly(spec)) return false
      facts.push({ tool: 'ssh', kind: 'dynamic', spec: written, listen: spec, target: null })
      return true
    }
    if (flag === 'R' && isListenOnly(spec)) {
      facts.push({ tool: 'ssh', kind: 'remote-dynamic', spec: written, listen: spec, target: null })
      return true
    }
    const sides = forwardSides(spec)
    if (sides.listen === null) return false
    facts.push({ tool: 'ssh', kind: flag === 'L' ? 'local' : 'remote', spec: written, ...sides })
    return true
  }
  const option = (value: string, written: string): boolean => {
    const m = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(value.trim())
    if (!m) return true
    const key = m[1].toLowerCase(), rest = m[2].trim()
    if (key === 'forkafterauthentication') { if (/^(?:yes|true)$/i.test(rest)) background = true; return true }
    if (key === 'sessiontype' || key === 'controlmaster' || key === 'controlpath') return true
    const map: Record<string, 'L' | 'R' | 'D'> = { localforward: 'L', remoteforward: 'R', dynamicforward: 'D' }
    const flag = map[key]
    if (!flag) return true
    // The config form puts a space between the two sides: `8080 host:80`.
    const parts = rest.split(/\s+/)
    if (flag === 'D' || (flag === 'R' && parts.length === 1)) return forward(flag, parts[0], written)
    if (parts.length !== 2) return false
    const target = fields(parts[1])
    if (!(target.length === 2 && PORT.test(target[1])) && !parts[1].startsWith('/')) return false
    facts.push({ tool: 'ssh', kind: flag === 'L' ? 'local' : 'remote', spec: written, listen: parts[0], target: parts[1] })
    return true
  }
  // OpenSSH reads options before and after the destination, up to the first
  // word after it: the remote command.
  while (i < words.length) {
    const w = words[i]
    if (w === '--') { i++; if (destination === null && i < words.length) destination = words[i]; break }
    if (!w.startsWith('-') || w === '-') {
      if (destination !== null) break
      destination = w; i++; continue
    }
    for (let j = 1; j < w.length; j++) {
      const c = w[j]
      if (SSH_SWITCHES.includes(c)) { if (c === 'f') background = true; continue }
      if (!SSH_VALUES.includes(c)) return null
      const attached = w.slice(j + 1)
      const value = attached !== '' ? attached : words[++i]
      if (value === undefined) return null
      const written = `-${c} ${value}`
      if (c === 'O') return null
      if ((c === 'L' || c === 'R' || c === 'D') && !forward(c, value, written)) return null
      if (c === 'o' && !option(value, `-o ${value}`)) return null
      break
    }
    i++
  }
  if (facts.length === 0 || destination === null) return []
  return facts.map((f) => ({ ...f, via: destination, background }))
}

// ---- Go flag packages (chisel, ligolo-ng) -----------------------------------

/** Go's `flag` package: `-x` or `--x`, `-x=v` or `-x v` for a value flag;
 *  parsing stops at the first word that is not a flag. Null on an unknown flag. */
function goFlags(words: string[], from: number, bools: readonly string[], values: readonly string[]):
  { flags: Map<string, string[]>; rest: string[] } | null {
  const flags = new Map<string, string[]>()
  let i = from
  for (; i < words.length; i++) {
    const w = words[i]
    if (w === '--') { i++; break }
    if (!w.startsWith('-') || w === '-') break
    const body = w.replace(/^--?/, '')
    const eq = body.indexOf('=')
    const name = eq < 0 ? body : body.slice(0, eq)
    let value: string
    if (bools.includes(name)) value = eq < 0 ? 'true' : body.slice(eq + 1)
    else if (values.includes(name)) {
      if (eq >= 0) value = body.slice(eq + 1)
      else { const next = words[++i]; if (next === undefined) return null; value = next }
    } else return null
    const own = flags.get(name)
    if (own) own.push(value); else flags.set(name, [value])
  }
  return { flags, rest: words.slice(i) }
}

const last = (flags: Map<string, string[]>, ...names: string[]): string | null => {
  for (const n of names) { const v = flags.get(n); if (v) return v[v.length - 1] }
  return null
}
const on = (flags: Map<string, string[]>, name: string): boolean => {
  const v = last(flags, name)
  return v !== null && !/^(?:false|0)$/i.test(v)
}

// ---- chisel ----------------------------------------------------------------

const CHISEL_CLIENT_BOOLS = ['tls-skip-verify', 'v', 'pid'] as const
const CHISEL_CLIENT_VALUES = ['fingerprint', 'auth', 'keepalive', 'max-retry-count', 'max-retry-interval', 'proxy', 'header', 'hostname', 'sni', 'tls-ca', 'tls-key', 'tls-cert'] as const
const CHISEL_SERVER_BOOLS = ['reverse', 'socks5', 'v', 'pid', 'keygen'] as const
const CHISEL_SERVER_VALUES = ['host', 'p', 'port', 'key', 'keyfile', 'keyseed', 'authfile', 'auth', 'keepalive', 'backend', 'tls-key', 'tls-cert', 'tls-domain', 'tls-ca'] as const

function chisel(words: string[]): TunnelFact[] | null {
  const mode = words[1]
  if (mode === 'server') {
    const parsed = goFlags(words, 2, CHISEL_SERVER_BOOLS, CHISEL_SERVER_VALUES)
    if (!parsed || parsed.rest.length > 0) return null
    const port = last(parsed.flags, 'port', 'p'), host = last(parsed.flags, 'host')
    return [{
      tool: 'chisel', kind: 'server', spec: words.slice(1).join(' '),
      listen: port ? (host ? `${host}:${port}` : port) : null, target: null, via: null, background: false
    }]
  }
  if (mode !== 'client') return []
  const parsed = goFlags(words, 2, CHISEL_CLIENT_BOOLS, CHISEL_CLIENT_VALUES)
  if (!parsed) return null
  const [server, ...remotes] = parsed.rest
  if (!server || remotes.length === 0) return null
  const out: TunnelFact[] = []
  for (const remote of remotes) {
    if (remote.startsWith('-')) return null
    const reverse = remote.startsWith('R:')
    const body = (reverse ? remote.slice(2) : remote).replace(/\/(?:tcp|udp)$/, '')
    if (body.startsWith('stdio:')) return null
    const f = fields(body)
    if (f.some((x) => x === '')) return null
    const base = { tool: 'chisel' as const, spec: remote, via: server, background: false }
    if (f[f.length - 1] === 'socks') {
      out.push({ ...base, kind: reverse ? 'remote-dynamic' : 'dynamic', listen: f.length > 1 ? f.slice(0, -1).join(':') : null, target: null })
      continue
    }
    if (!PORT.test(f[f.length - 1])) return null
    out.push({
      ...base, kind: reverse ? 'remote' : 'local',
      // `3000` and `host:3000` leave a side to chisel's defaults: not written.
      listen: f.length >= 3 ? f.slice(0, -2).join(':') : null,
      target: f.length >= 2 ? f.slice(-2).join(':') : null
    })
  }
  return out
}

// ---- ligolo-ng -------------------------------------------------------------

const LIGOLO_AGENT_BOOLS = ['ignore-cert', 'retry', 'v', 'version'] as const
const LIGOLO_AGENT_VALUES = ['connect', 'bind', 'accept-fingerprint', 'socks', 'socks-user', 'socks-pass', 'proxy', 'ua'] as const
const LIGOLO_PROXY_BOOLS = ['selfcert', 'autocert', 'daemon', 'nobanner', 'v', 'version'] as const
const LIGOLO_PROXY_VALUES = ['laddr', 'certfile', 'keyfile', 'allow-domains', 'selfcert-domain', 'config', 'api-laddr', 'cpu-profile'] as const

function ligoloAgent(words: string[], named: boolean): TunnelFact[] | null {
  const parsed = goFlags(words, 1, LIGOLO_AGENT_BOOLS, LIGOLO_AGENT_VALUES)
  // A program called `agent` is ligolo-ng's only with its own flags.
  if (!parsed) return named ? null : []
  if (parsed.rest.length > 0 || on(parsed.flags, 'version')) return named ? null : []
  const connect = last(parsed.flags, 'connect'), bind = last(parsed.flags, 'bind')
  if (!connect && !bind) return named ? null : []
  return [{
    tool: 'ligolo-ng', kind: 'agent', spec: words.slice(1).join(' '),
    listen: bind, target: null, via: connect, background: false
  }]
}

function ligoloProxy(words: string[], named: boolean): TunnelFact[] | null {
  const parsed = goFlags(words, 1, LIGOLO_PROXY_BOOLS, LIGOLO_PROXY_VALUES)
  if (!parsed) return named ? null : []
  if (parsed.rest.length > 0 || on(parsed.flags, 'version')) return named ? null : []
  // `proxy` alone could be any program; one of ligolo's certificate or
  // address options says it is this one.
  const own = ['laddr', 'selfcert', 'autocert', 'certfile'].some((n) => parsed.flags.has(n))
  if (!named && !own) return []
  return [{
    tool: 'ligolo-ng', kind: 'proxy', spec: words.slice(1).join(' ') || words[0],
    listen: last(parsed.flags, 'laddr'), target: null, via: null, background: false
  }]
}

// ---- socat -----------------------------------------------------------------

const SOCAT_BOOLS = /^-(?:d+|D|v|x|u|U|g|4|6|ly|lu|lm|lh|ls)$/
const SOCAT_ATTACHED = /^-(?:b|t|T|L|W|lp)\S+$/
const SOCAT_NEXT = /^-(?:lf|r|R)$/
const TCP_LISTEN = /^TCP[46]?-(?:LISTEN|L)$/i
const TCP_CONNECT = /^TCP[46]?(?:-CONNECT)?$/i

function socat(words: string[]): TunnelFact[] | null {
  let i = 1
  for (; i < words.length; i++) {
    const w = words[i]
    if (!w.startsWith('-') || w === '-') break
    if (SOCAT_BOOLS.test(w) || SOCAT_ATTACHED.test(w)) continue
    if (SOCAT_NEXT.test(w)) { i++; continue }
    return null
  }
  const addresses = words.slice(i)
  if (addresses.length !== 2) return []
  const type = (a: string): string => a.split(/[:,]/)[0]
  const listens = addresses.map((a) => TCP_LISTEN.test(type(a)))
  const tcp = addresses.every((a, k) => listens[k] || TCP_CONNECT.test(type(a)))
  if (!tcp) return []
  const spec = addresses.join(' ')
  if (listens[0] !== listens[1]) {
    const [listen, target] = listens[0] ? addresses : [addresses[1], addresses[0]]
    return [{ tool: 'socat', kind: 'listen', spec, listen, target, via: null, background: false }]
  }
  return [{ tool: 'socat', kind: 'relay', spec, listen: null, target: null, via: null, background: false }]
}

// ---- sshuttle --------------------------------------------------------------

const SSHUTTLE_BOOLS = ['--dns', '-N', '--auto-nets', '-H', '--auto-hosts', '-v', '-vv', '-vvv', '--verbose', '-q', '--quiet',
  '-D', '--daemon', '--no-latency-control', '--disable-ipv6', '--syslog', '--no-sudo-pythonpath', '--sudo-pythonpath', '--to-ns-bypass'] as const
const SSHUTTLE_VALUES = ['-r', '--remote', '-x', '--exclude', '-X', '--exclude-from', '-e', '--ssh-cmd', '-l', '--listen',
  '--method', '--python', '--pidfile', '-s', '--subnets', '--ns-hosts', '--to-ns', '--user', '--group', '--tmark',
  '--latency-buffer-size', '--seed-hosts', '--sudoers-filename', '--remote-shell', '--namespace'] as const

function sshuttle(words: string[]): TunnelFact[] | null {
  const values = new Map<string, string[]>()
  const subnets: string[] = []
  let background = false
  for (let i = 1; i < words.length; i++) {
    const w = words[i]
    if (!w.startsWith('-') || w === '-') { subnets.push(w); continue }
    if (w === '-V' || w === '--version' || w === '-h' || w === '--help') return []
    if ((SSHUTTLE_BOOLS as readonly string[]).includes(w)) { if (w === '-D' || w === '--daemon') background = true; continue }
    let name = w, value: string | undefined
    const eq = w.indexOf('=')
    if (w.startsWith('--') && eq > 0) { name = w.slice(0, eq); value = w.slice(eq + 1) }
    else if (!w.startsWith('--') && w.length > 2 && (SSHUTTLE_VALUES as readonly string[]).includes(w.slice(0, 2))) { name = w.slice(0, 2); value = w.slice(2) }
    if (!(SSHUTTLE_VALUES as readonly string[]).includes(name)) return null
    if (value === undefined) { value = words[++i]; if (value === undefined) return null }
    const own = values.get(name)
    if (own) own.push(value); else values.set(name, [value])
  }
  const remote = (values.get('-r') ?? values.get('--remote'))?.at(-1) ?? null
  if (!remote) return []
  const listen = (values.get('-l') ?? values.get('--listen'))?.at(-1) ?? null
  return [{
    tool: 'sshuttle', kind: 'routes', spec: words.slice(1).join(' '),
    listen, target: subnets.length ? subnets.join(' ') : null, via: remote, background
  }]
}
