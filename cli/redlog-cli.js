#!/usr/bin/env node
// RedLog CLI — talk to the RedLog HTTP API from any shell or agent
// Usage: redlog-cli <command> [options]

const fs = require('fs')
const path = require('path')
const http = require('http')
const os = require('os')

// A checkout and an npm install keep package.json one level up. An installed
// RedLog ships one beside this file instead, written at build time
// (scripts/build-cli-manifest.mjs), because the app's own package.json is
// inside app.asar, which plain Node cannot read.
let VERSION = 'dev'
for (const manifest of ['../package.json', './package.json']) {
  try { VERSION = require(manifest).version; break } catch { /* try the next place */ }
}

const TOKEN_PATH = path.join(os.homedir(), '.redlog', 'api-token')
const PORT_PATH = path.join(os.homedir(), '.redlog', 'api-port')

function readToken() {
  try { return fs.readFileSync(TOKEN_PATH, 'utf-8').trim() } catch {
    console.error('Error: RedLog not running (no api-token found at ~/.redlog/api-token)')
    process.exit(1)
  }
}

function readPort() {
  try { return parseInt(fs.readFileSync(PORT_PATH, 'utf-8').trim()) } catch { return 6660 }
}

function requestRaw(method, path) {
  return new Promise((resolve, reject) => {
    const token = readToken()
    const port = readPort()
    const opts = {
      hostname: '127.0.0.1', port, path, method,
      headers: { 'Authorization': `Bearer ${token}` }
    }
    const req = http.request(opts, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const buffer = Buffer.concat(chunks)
        if (res.statusCode < 200 || res.statusCode >= 300) {
          console.error(`Error ${res.statusCode}: ${buffer.toString()}`)
          process.exit(1)
        }
        resolve({ status: res.statusCode, headers: res.headers, buffer })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const token = readToken()
    const port = readPort()
    const postData = body ? JSON.stringify(body) : null

    const opts = {
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {})
      }
    }

    const req = http.request(opts, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString()
        if (res.statusCode < 200 || res.statusCode >= 300) {
          console.error(`Error ${res.statusCode}: ${raw}`)
          process.exit(1)
        }
        try { resolve({ status: res.statusCode, data: JSON.parse(raw) }) }
        catch { resolve({ status: res.statusCode, data: raw }) }
      })
    })
    req.on('error', (err) => {
      if (err.code === 'ECONNREFUSED') {
        console.error(`Error: Cannot connect to RedLog API on port ${port}. Is RedLog running?`)
        process.exit(1)
      }
      reject(err)
    })
    if (postData) req.write(postData)
    req.end()
  })
}

// The count line says how many rows the delivery policy kept out of an answer.
function withheldNote(data) {
  return data.excluded > 0 ? ` (${data.excluded} withheld by the delivery policy)` : ''
}

// Flags that take no value: `--json foo` must leave `foo` a positional.
const BOOLEAN_FLAGS = new Set(['json', 'csv', 'full', 'all'])

function parseArgs(args) {
  const flags = {}
  const positional = []
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2)
      if (BOOLEAN_FLAGS.has(key)) { flags[key] = true; continue }
      flags[key] = args[i + 1] || true
      i++
    } else {
      positional.push(args[i])
    }
  }
  return { flags, positional }
}

// ── Read-only queries (C4.1) ────────────────────────────────────────────────
// Output is for an agent's context window: one line per row, every long value
// cut with a note saying how much was left out and how to read the rest, and
// a last line that says whether the answer is complete. An error exits nonzero
// on stderr; an empty answer says "0" and "complete" on stdout. The two never
// look alike (Constitution VI).

function fail(message) {
  console.error(`Error: ${message}`)
  process.exit(1)
}

/** `--since` / `--before`: milliseconds, an ISO time with a zone, a UTC date,
 *  or a duration ago (`90m`, `2h`, `3d`). A time without a zone is refused: the
 *  table is in UTC, and a local reading would shift it silently. */
function parseTimeFlag(value, name) {
  if (value === undefined) return undefined
  const raw = String(value).trim()
  if (/^\d+$/.test(raw)) return Number(raw)
  const ago = /^(\d+)(s|m|h|d)$/.exec(raw)
  if (ago) return Date.now() - Number(ago[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[ago[2]]
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return Date.parse(`${raw}T00:00:00Z`)
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const ms = Date.parse(raw)
    if (Number.isFinite(ms)) return ms
  }
  fail(`--${name} must be ms, an ISO time with a zone (2026-12-24T10:00Z), a date (2026-12-24) or a duration ago (2h)`)
}

/** `--limit`, `--max-chars`, `--offset`, `--bytes`: a positive integer, capped. */
function intFlag(value, name, fallback, max, min = 1) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < min) fail(`--${name} must be an integer of at least ${min}`)
  return Math.min(n, max)
}

/** Most a value may show; a larger `--max-chars` is capped so no command
 *  dumps a whole body. `redlog-cli body` pages one in full. */
const MAX_CHARS_CAP = 20000

function clip(value, max, ref) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text === undefined) return ''
  const flat = text.replace(/\s+/g, ' ')
  if (flat.length <= max) return flat
  return `${flat.slice(0, max)}…[+${flat.length - max} chars${ref ? `; ${ref}` : ''}]`
}

/** Where the rest of a cut value can be read. */
function refFor(event, field) {
  const sha = event.data && event.data[`${field}_ref`] && event.data[`${field}_ref`].sha256
  return sha ? `redlog-cli body ${sha}` : `redlog-cli query event:${event.id} --max-chars ${MAX_CHARS_CAP}`
}

/** A body as one cut line. A row the mask did not change keeps its body in
 *  the body store and carries only the reference, so that is what is named. */
function bodyLine(event, field, max) {
  const inline = bodyText(event.data[field])
  if (inline) return clip(inline, max, refFor(event, field))
  const ref = event.data[`${field}_ref`]
  return ref && ref.sha256 ? `(${ref.size ?? '?'} bytes stored; redlog-cli body ${ref.sha256})` : ''
}

/** A JSON copy with every long string cut the same way. */
function clipDeep(value, max, ref) {
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}…[+${value.length - max} chars; ${ref}]` : value
  if (Array.isArray(value)) return value.map((v) => clipDeep(v, max, ref))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = clipDeep(v, max, ref)
    return out
  }
  return value
}

const utc = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z')
const bodyText = (v) => (v && typeof v === 'object' && typeof v.data === 'string' ? v.data : typeof v === 'string' ? v : '')

/** The one line that says what an event is. */
function summarize(e) {
  const d = e.data || {}
  const input = d.tool_input && typeof d.tool_input === 'object' ? d.tool_input.command : undefined
  if (typeof d.command === 'string') return d.command
  if (typeof input === 'string') return `${d.tool_name || 'tool'}: ${input}`
  if (typeof d.url === 'string') return [d.method, d.status, d.url].filter((x) => x !== undefined && x !== '').join(' ')
  if (Array.isArray(d.matches)) return d.matches.map((m) => `${m.type}(${m.confidence}): ${m.preview}`).join(' | ')
  if (typeof d.title === 'string') return d.title
  for (const k of ['query_name', 'preview', 'output_preview', 'message', 'text', 'stdout']) if (typeof d[k] === 'string') return d[k]
  return JSON.stringify(d)
}

function eventLine(e, max) {
  const kind = e.data && e.data.subtype ? `${e.agentType}:${e.data.subtype}` : e.agentType
  const target = e.targetId ? ` @${e.targetId}` : ''
  return `${utc(e.timestamp)}  ${e.id}  ${kind}${target}  ${clip(summarize(e), max, `redlog-cli query event:${e.id} --max-chars ${MAX_CHARS_CAP}`)}`
}

/** The page's first line: how many rows, and how many the delivery withheld. */
function countLine(n, noun, data) {
  return `${n} ${noun}${withheldNote(data)}`
}

/** The page's last line: complete, or the exact command for the next page. */
function pageLine(data, again) {
  if (data.hasMore && data.nextCursor) return `more: ${again} --cursor ${data.nextCursor}`
  return 'end: this is the last page'
}

/** The command line to repeat for the next page, without its old cursor. */
function againCommand() {
  const out = ['redlog-cli']
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cursor') { i++; continue }
    out.push(/^[\w@%+=:,./-]+$/.test(argv[i]) ? argv[i] : `'${argv[i].replace(/'/g, "'\\''")}'`)
  }
  return out.join(' ')
}

/** Print a page of events as lines or, with `--json`, as one JSON object. */
function printEvents(data, flags, noun) {
  const json = !!flags.json
  const max = intFlag(flags['max-chars'], 'max-chars', json ? 2000 : 160, MAX_CHARS_CAP)
  const events = data.events || []
  if (json) {
    console.log(JSON.stringify({
      count: events.length, excluded: data.excluded || 0, hasMore: !!data.hasMore, nextCursor: data.nextCursor || null,
      events: events.map((e) => clipDeep(e, max, `redlog-cli query event:${e.id} --max-chars ${MAX_CHARS_CAP}`))
    }))
    return
  }
  console.log(countLine(events.length, noun, data))
  for (const e of events) console.log(`  ${eventLine(e, max)}`)
  console.log(pageLine(data, againCommand()))
}

/** `target_id`, `since` and `before` for `GET /api/events`, from the flags. */
function eventRangeParams(flags) {
  const params = new URLSearchParams()
  if (flags.target) params.set('target_id', flags.target)
  const since = parseTimeFlag(flags.since, 'since')
  const before = parseTimeFlag(flags.before, 'before')
  if (since !== undefined) params.set('since', String(since))
  if (before !== undefined) params.set('before', String(before))
  return params
}

function pageParams(params, flags, fallback, max) {
  params.set('limit', String(intFlag(flags.limit, 'limit', fallback, max)))
  if (flags.cursor !== undefined) {
    if (flags.cursor === true) fail('--cursor needs the value a previous page printed')
    params.set('cursor', flags.cursor)
  }
}

async function main() {
  const args = process.argv.slice(2)
  const command = args[0]

  if (!command || command === 'help' || command === '-h' || command === '--help') {
    console.log(`
RedLog CLI v${VERSION}

Usage:
  redlog-cli log <agent_type> [--target <id>] [--data '{"key":"val"}']
  redlog-cli mark <title> [--notes "..."] [--target <id>]
  redlog-cli search <query> [--limit N]
  redlog-cli events [--agent_type <type>] [--limit N] [--target <id>]
  redlog-cli loot scan <text>
  redlog-cli query <query> [--limit N] [--cursor C] [--json] [--max-chars N]
  redlog-cli target <id> [--type <agent_type>] [--since T] [--before T] [--limit N] [--cursor C] [--json]
  redlog-cli http [--target <id>] [--method M] [--status 404|4] [--host H] [--grep text] [--since T] [--before T] [--limit N] [--cursor C] [--json]
  redlog-cli loot [list] [--target <id>] [--since T] [--before T] [--limit N] [--cursor C] [--json]
  redlog-cli deconflict <ip|domain> [--since T] [--before T] [--limit N] [--cursor C] [--json|--csv]
  redlog-cli body <sha256> [--offset N] [--bytes N]
  redlog-cli screenshot
  redlog-cli recording [status|pause|resume|toggle]
  redlog-cli replay <event_id>
  redlog-cli status
  redlog-cli health
  redlog-cli token
  redlog-cli whoami
  redlog-cli operators [list]
  redlog-cli chain [status|anchor|verify [--full]|anchors|export-ots <id> [--out <file>]|upgrade [<id>|--all]]
  redlog-cli export bundle [--scope-basis current|at-event]

Read-only queries print one line per row, cut long values with a note on how
to read the rest, and end with "end:" or "more: <command for the next page>".
T is ms, an ISO time with a zone (2026-12-24T10:00Z), a date or a duration ago (2h).

Credentials: ~/.redlog/api-token and ~/.redlog/api-port (no environment overrides).

Examples:
  redlog-cli log terminal --data '{"subtype":"command","command":"nmap -sV target.com"}'
  redlog-cli mark "Found SQLi in /api/users" --target api.example.com
  redlog-cli search "password"
  redlog-cli query "tool:Bash nmap" --limit 20
  redlog-cli deconflict 10.0.0.5 --since 2026-12-24T08:00Z --before 2026-12-24T18:00Z
  redlog-cli loot "root:x:0:0:root:/root:/bin/bash"
  redlog-cli whoami
  redlog-cli chain anchor
  printf 'header = "Authorization: Bearer %s"\n' "$(redlog-cli token)" | curl -s -K - http://127.0.0.1:6660/api/events
`)
    return
  }

  if (process.env.REDLOG_TOKEN) {
    fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true })
    // Override for this invocation only — read from env
  }

  const { flags, positional } = parseArgs(args.slice(1))

  switch (command) {
    case 'log': {
      const agentType = positional[0]
      if (!agentType) { console.error('Usage: redlog-cli log <agent_type> [--target <id>] [--data \'...\']'); process.exit(1) }
      let data = {}
      if (flags.data) {
        try { data = JSON.parse(flags.data) } catch { data = { raw: flags.data } }
      }
      const res = await request('POST', '/api/events', {
        agent_type: agentType,
        data,
        target_id: flags.target || undefined
      })
      if (res.status === 201) {
        console.log(`Event created: ${res.data.id} (${res.data.agentType})`)
      } else {
        console.error(`Error ${res.status}:`, res.data)
        process.exit(1)
      }
      break
    }

    case 'mark': {
      const title = positional[0]
      if (!title) { console.error('Usage: redlog-cli mark <title> [--notes ...] [--target ...]'); process.exit(1) }
      // A new mark has a title and notes. Refusing the old flags here says so,
      // where dropping them would look like an accepted severity.
      for (const gone of ['severity', 'category']) {
        if (flags[gone] !== undefined) { console.error(`Unknown option --${gone}: a mark has a title and notes only.`); process.exit(1) }
      }
      const res = await request('POST', '/api/marker', {
        title,
        notes: flags.notes || flags.note || '',
        target_id: flags.target || undefined
      })
      if (res.status === 201) {
        console.log(`Marker created: ${res.data.id} ${title}`)
      } else {
        console.error(`Error ${res.status}:`, res.data)
        process.exit(1)
      }
      break
    }

    case 'search': {
      const query = positional[0]
      if (!query) { console.error('Usage: redlog-cli search <query> [--limit N]'); process.exit(1) }
      const limit = flags.limit || 20
      const res = await request('GET', `/api/events/search?q=${encodeURIComponent(query)}&limit=${limit}`)
      if (res.status === 200) {
        console.log(`${res.data.count} results for "${query}"${withheldNote(res.data)}:`)
        for (const e of res.data.events) {
          const time = new Date(e.timestamp).toLocaleTimeString()
          const target = e.targetId ? ` → ${e.targetId}` : ''
          console.log(`  [${time}] ${e.agentType}: ${JSON.stringify(e.data).slice(0, 100)}${target}`)
        }
      } else {
        console.error(`Error ${res.status}:`, res.data)
        process.exit(1)
      }
      break
    }

    case 'events': {
      const params = new URLSearchParams()
      if (flags.agent_type) params.set('agent_type', flags.agent_type)
      if (flags.limit) params.set('limit', flags.limit)
      if (flags.target) params.set('target_id', flags.target)
      const res = await request('GET', `/api/events?${params}`)
      if (res.status === 200) {
        console.log(`${res.data.count} events${withheldNote(res.data)}:`)
        for (const e of res.data.events.slice(0, 30)) {
          const time = new Date(e.timestamp).toLocaleTimeString()
          console.log(`  [${time}] ${e.agentType}: ${JSON.stringify(e.data).slice(0, 100)}`)
        }
        if (res.data.count > 30) console.log(`  ... and ${res.data.count - 30} more`)
      } else {
        console.error(`Error ${res.status}:`, res.data)
      }
      break
    }

    case 'loot': {
      // `loot` and `loot list` read the loot the project recorded; `loot scan
      // <text>` (and the older `loot <text>`) scans text and records what it finds.
      if (positional.length === 0 || (positional[0] === 'list' && positional.length === 1)) {
        // Built outside this block: it also holds the scan's POST, and the
        // agent contract test reads every parameter set here as a scan field.
        const params = eventRangeParams(flags)
        pageParams(params, flags, 50, 1000)
        const res = await request('GET', `/api/events?agent_type=loot&${params}`)
        printEvents(res.data, flags, 'loot rows')
        break
      }
      const text = (positional[0] === 'scan' ? positional.slice(1) : positional).join(' ')
      if (!text) { console.error('Usage: redlog-cli loot scan <text>'); process.exit(1) }
      const res = await request('POST', '/api/loot/scan', { text })
      if (res.status === 200) {
        const findings = res.data.findings || []
        if (findings.length === 0) {
          console.log('No loot detected.')
        } else {
          console.log(`${findings.length} loot item(s) found:`)
          for (const f of findings) {
            console.log(`  [${f.confidence}] ${f.type}: ${f.value}`)
          }
        }
      } else {
        console.error(`Error ${res.status}:`, res.data)
      }
      break
    }

    case 'screenshot': {
      const res = await request('POST', '/api/screenshot')
      if (res.status === 200) {
        if (!res.data.captured) { console.error(res.data.error || 'Screenshot failed'); process.exit(1) }
        console.log(`Screenshot saved: ${res.data.filePath}`)
      } else {
        console.error(`Error ${res.status}:`, res.data)
      }
      break
    }

    case 'recording': {
      const sub = positional[0] || 'status'
      if (sub === 'status') {
        const res = await request('GET', '/api/recording')
        if (res.status === 200) console.log(res.data.recording ? 'recording' : 'paused')
        else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
      } else if (sub === 'pause' || sub === 'resume' || sub === 'toggle') {
        const res = await request('POST', '/api/recording', { action: sub })
        if (res.status === 200) console.log(res.data.recording ? 'recording' : 'paused')
        else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
      } else {
        console.error('Usage: redlog-cli recording [status|pause|resume|toggle]'); process.exit(1)
      }
      break
    }

    case 'replay': {
      const evId = positional[0]
      if (!evId) { console.error('Usage: redlog-cli replay <event_id>'); process.exit(1) }
      const res = await request('POST', '/api/terminal/replay', { eventId: evId })
      if (res.status === 200) {
        const d = res.data
        console.log(`# ${d.command}  (exit ${d.exitCode}, ${d.durationSec}s)`)
        console.log(d.text || '(no output)')
      } else {
        console.error(`Error ${res.status}:`, res.data); process.exit(1)
      }
      break
    }

    case 'status': {
      const res = await request('GET', '/api/status')
      if (res.status === 200) {
        const d = res.data
        const ip = d.ip
        console.log(`RedLog Status:`)
        console.log(`  Events:     ${d.eventCount}`)
        console.log(`  Scope:      ${d.scopeViolations > 0 ? `${d.scopeViolations} violations` : 'OK'}`)
        if (ip) {
          console.log(`  IP safety:  ${ip.ipSafety || 'unknown'}`)
          console.log(`  External IP: ${ip.externalIP || 'unknown'}`)
        }
        if (d.capture) {
          const c = d.capture
          const mark = c.verdict === 'dark' ? '⚠ RECORDING NOTHING' : c.verdict === 'partial' ? 'wired but idle' : 'recording'
          console.log(`  Capture:    ${mark}`)
          for (const s of c.sources) {
            const flag = s.installed === false ? 'not installed' : s.state
            console.log(`    - ${s.id.padEnd(18)} ${flag}`)
          }
        }
      } else {
        console.error(`Error ${res.status}:`, res.data)
      }
      break
    }

    case 'health': {
      try {
        const port = readPort()
        const res = await request('GET', '/api/health')
        console.log(res.status === 200 ? `RedLog API running on port ${port}` : 'RedLog API error')
      } catch {
        console.error('RedLog API not reachable')
        process.exit(1)
      }
      break
    }

    case 'token': {
      const token = readToken()
      process.stdout.write(token)
      break
    }

    case 'whoami': {
      const res = await request('GET', '/api/whoami')
      if (res.status === 200) {
        const op = res.data.operator
        const tag = op.isPrimary ? ' (PRIMARY)' : ''
        console.log(`Operator: ${op.name}${tag}`)
        console.log(`  ID:         ${op.id}`)
        console.log(`  Engagement: ${res.data.engagementId}`)
      } else {
        console.error(`Error ${res.status}:`, res.data)
        process.exit(1)
      }
      break
    }

    case 'operators': {
      const sub = positional[0] || 'list'
      if (sub !== 'list') {
        console.error(`Unknown operators subcommand: ${sub}. Only 'list' remains.`)
        process.exit(1)
      }
      const res = await request('GET', '/api/operators')
      if (res.status === 200) {
        for (const op of res.data.operators) {
          const tag = op.isPrimary ? '[PRIMARY]' : op.revokedAt ? '[REVOKED]' : '         '
          console.log(`  ${tag} ${op.id.padEnd(28)} ${op.name}`)
        }
      } else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
      break
    }

    case 'export': {
      const sub = positional[0]
      if (sub === 'bundle') {
        // Spec 077 FR-118: judge each row by the scope at the time it happened.
        const basis = flags['scope-basis']
        if (basis !== undefined && basis !== 'current' && basis !== 'at-event') {
          console.error('Usage: redlog-cli export bundle [--scope-basis current|at-event]')
          process.exit(1)
        }
        const res = await request('POST', '/api/export/bundle', basis ? { scope_basis: basis } : undefined)
        if (res.status === 201) {
          console.log(`Bundle written: ${res.data.outDir}`)
          console.log(`  files: ${res.data.manifest.files.length}`)
          if (res.data.manifest.lastAnchor) {
            console.log(`  last anchor: ${res.data.manifest.lastAnchor.status} @ event_count=${res.data.manifest.lastAnchor.eventCount}`)
          }
        } else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
      } else {
        console.error(`Unknown export subcommand: ${sub}. Use bundle`)
        process.exit(1)
      }
      break
    }

    case 'chain': {
      const sub = positional[0] || 'status'
      if (sub === 'status') {
        const res = await request('GET', '/api/chain')
        if (res.status === 200) {
          console.log(`Chain length: ${res.data.length} events`)
          const a = res.data.lastAnchor
          if (a) {
            const ok = a.calendarReceipts.filter((r) => r.ok).length
            console.log(`Last anchor:  ${a.status} (${ok}/${a.calendarReceipts.length} calendars) @ ${new Date(a.createdAt).toLocaleString()}`)
            console.log(`  head_hash:  ${a.headHash}`)
            console.log(`  event_count: ${a.eventCount}`)
          } else {
            console.log(`Last anchor:  (none yet)`)
          }
        } else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
      } else if (sub === 'anchor') {
        const res = await request('POST', '/api/anchors')
        if (res.data && res.data.skipped) {
          console.log(`skipped: ${res.data.skipped}`)
        } else if (res.status === 201 && res.data.anchor) {
          const a = res.data.anchor
          const ok = a.calendarReceipts.filter((r) => r.ok).length
          console.log(`Anchor ${a.status}: ${ok}/${a.calendarReceipts.length} calendars`)
          for (const r of a.calendarReceipts) {
            console.log(`  ${r.ok ? 'OK ' : 'FAIL'} ${r.calendar}${r.error ? ' — ' + r.error : ''}`)
          }
        } else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
      } else if (sub === 'verify') {
        const full = !!flags.full
        const res = await request('GET', `/api/anchors/verify${full ? '?full=1' : ''}`)
        if (res.status === 200) {
          if (full) {
            const d = res.data
            console.log(d.ok
              ? `OK — walked ${d.walked} events, hash chain intact`
              : `BROKEN at event ${d.brokenAtEventId}: ${d.brokenReason}`)
            if (d.currentHead) console.log(`  current head: ${d.currentHead}`)
            if (d.anchor) console.log(`  anchor match: ${d.anchorMatchesWalkedHead ? 'yes' : 'no'} (anchor covers ${d.anchor.eventCount})`)
            const anomalies = d.clockAnomalies || []
            if (anomalies.length > 0) {
              console.log(`  clock anomalies: ${anomalies.length}`)
              for (const a of anomalies.slice(0, 5)) {
                console.log(`    ${a.eventId} wall_delta=${a.wallDeltaMs}ms mono_delta=${a.monoDeltaMs}ms diff=${a.diffMs}ms host=${a.hostname}`)
              }
              if (anomalies.length > 5) console.log(`    ... and ${anomalies.length - 5} more`)
            } else {
              console.log(`  clock anomalies: 0`)
            }
            if (!d.ok) process.exit(2)
          } else if (!res.data.anchor) {
            // Never anchored — not a mismatch. Exiting 2 here made `chain
            // verify` a permanent red in CI until the first hourly anchor
            // landed, and told the operator to investigate a non-problem.
            console.log('NO ANCHOR YET — nothing to verify against')
            if (res.data.currentHead) console.log(`  current head:       ${res.data.currentHead}`)
            console.log('  run `redlog-cli chain anchor` to create the first one,')
            console.log('  or `redlog-cli chain verify --full` to re-walk the chain itself')
          } else {
            console.log(res.data.ok ? 'OK — latest anchor is a prefix of current chain' : 'MISMATCH — investigate')
            console.log(`  anchor event_count: ${res.data.anchor.eventCount}`)
            if (res.data.currentHead) console.log(`  current head:       ${res.data.currentHead}`)
            if (!res.data.ok) process.exit(2)
          }
        } else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
      } else if (sub === 'anchors') {
        const limit = flags.limit || 20
        const res = await request('GET', `/api/anchors?limit=${limit}`)
        if (res.status === 200) {
          for (const a of res.data.anchors) {
            const ok = a.calendarReceipts.filter((r) => r.ok).length
            console.log(`  [${new Date(a.createdAt).toISOString()}] ${a.status.padEnd(8)} ${ok}/${a.calendarReceipts.length}  events=${a.eventCount}  head=${a.headHash.slice(0, 16)}...`)
          }
        } else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
      } else if (sub === 'upgrade') {
        if (flags.all || positional[1] === '--all') {
          const res = await request('POST', '/api/anchors/upgrade-all')
          if (res.data && res.data.skipped) {
            console.log(`skipped: ${res.data.skipped}`)
          } else if (res.status === 200) {
            console.log(`Upgraded ${res.data.upgraded}/${res.data.scanned} pending anchors`)
          } else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
        } else {
          const id = positional[1]
          if (!id) { console.error('Usage: redlog-cli chain upgrade <anchor-id> | --all'); process.exit(1) }
          const res = await request('POST', `/api/anchors/${encodeURIComponent(id)}/upgrade`)
          if (res.data && res.data.skipped) {
            console.log(`skipped: ${res.data.skipped}`)
          } else if (res.status === 200 && res.data.anchor) {
            const a = res.data.anchor
            const up = a.calendarReceipts.filter((r) => r.upgraded).length
            console.log(`Anchor ${a.id}: ${up}/${a.calendarReceipts.length} calendars upgraded (status=${a.status})`)
            for (const r of a.calendarReceipts) {
              const tag = r.upgraded ? 'UP  ' : r.ok ? 'PEND' : 'FAIL'
              const size = r.upgradedBytes ?? (r.receiptB64 ? Buffer.from(r.receiptB64, 'base64').length : 0)
              console.log(`  ${tag} ${r.calendar} (${size} B)${r.error ? ' — ' + r.error : ''}`)
            }
          } else { console.error(`Error ${res.status}:`, res.data); process.exit(1) }
        }
      } else if (sub === 'export-ots') {
        const id = positional[1]
        if (!id) { console.error('Usage: redlog-cli chain export-ots <anchor-id> [--out file.ots] [--calendar url]'); process.exit(1) }
        const qs = flags.calendar ? `?calendar=${encodeURIComponent(flags.calendar)}` : ''
        const res = await requestRaw('GET', `/api/anchors/${encodeURIComponent(id)}/ots${qs}`)
        if (res.status !== 200) {
          try { console.error(`Error ${res.status}:`, JSON.parse(res.buffer.toString())) } catch { console.error(`Error ${res.status}`) }
          process.exit(1)
        }
        const outPath = flags.out || `redlog-anchor-${id}.ots`
        fs.writeFileSync(outPath, res.buffer)
        console.log(`Wrote ${res.buffer.length} bytes to ${outPath}`)
        console.log(`  head_hash: ${res.headers['x-redlog-head-hash'] || '?'}`)
        console.log(`  calendar:  ${res.headers['x-redlog-calendar'] || '?'}`)
        console.log(`  verify:    ots upgrade ${outPath} && ots verify ${outPath}`)
      } else {
        console.error(`Unknown chain subcommand: ${sub}. Use status|anchor|verify|anchors`)
        process.exit(1)
      }
      break
    }

    case 'query': {
      const query = positional.join(' ')
      if (query.length < 2) fail('Usage: redlog-cli query <query> [--limit N] [--cursor C] [--json] [--max-chars N] (at least 2 characters)')
      const params = new URLSearchParams()
      params.set('q', query)
      pageParams(params, flags, 20, 1000)
      const res = await request('GET', `/api/events/search?${params}`)
      printEvents(res.data, flags, 'events')
      break
    }

    case 'target': {
      const target = positional[0]
      if (!target) fail('Usage: redlog-cli target <id> [--type <agent_type>] [--since T] [--before T] [--limit N] [--cursor C] [--json]')
      const params = new URLSearchParams()
      params.set('target_id', target)
      if (flags.type) params.set('agent_type', flags.type)
      const since = parseTimeFlag(flags.since, 'since')
      const before = parseTimeFlag(flags.before, 'before')
      if (since !== undefined) params.set('since', String(since))
      if (before !== undefined) params.set('before', String(before))
      pageParams(params, flags, 30, 1000)
      const res = await request('GET', `/api/events?${params}`)
      printEvents(res.data, flags, `events for ${target}`)
      break
    }

    case 'http': {
      const params = new URLSearchParams()
      if (flags.target) params.set('target_id', flags.target)
      if (flags.method) params.set('method', flags.method)
      if (flags.status) params.set('status', flags.status)
      if (flags.host) params.set('host', flags.host)
      if (flags.grep) params.set('q', flags.grep)
      const since = parseTimeFlag(flags.since, 'since')
      const before = parseTimeFlag(flags.before, 'before')
      if (since !== undefined) params.set('since', String(since))
      if (before !== undefined) params.set('before', String(before))
      pageParams(params, flags, 20, 500)
      const res = await request('GET', `/api/http/flows?${params}`)
      const d = res.data
      const json = !!flags.json
      const max = intFlag(flags['max-chars'], 'max-chars', json ? 2000 : 160, MAX_CHARS_CAP)
      // One flow is its request row and its response row; the page is in flows.
      const flows = new Map()
      for (const e of d.events || []) {
        const id = (e.data && e.data.flow_id) || e.id
        if (!flows.has(id)) flows.set(id, { flowId: id, request: null, response: null })
        const f = flows.get(id)
        if (e.data.subtype === 'http_request_start') f.request = e
        else if (e.data.subtype === 'http_response') f.response = e
      }
      const list = [...flows.values()].map((f) => {
        const q = f.request || f.response
        const r = f.response
        return {
          flowId: f.flowId, time: q.timestamp, target: q.targetId || null,
          method: (f.request && f.request.data.method) || '', url: q.data.url || '', status: r ? r.data.status : null,
          contentType: r ? r.data.content_type || '' : '',
          requestEvent: f.request ? f.request.id : null, responseEvent: r ? r.id : null,
          requestBody: f.request ? bodyLine(f.request, 'request_body', max) : '',
          responseBody: r ? bodyLine(r, 'response_body', max) : ''
        }
      })
      if (json) {
        console.log(JSON.stringify({ count: list.length, excluded: d.excluded || 0, hasMore: !!d.hasMore, nextCursor: d.nextCursor || null, flows: list }))
        break
      }
      console.log(countLine(list.length, 'HTTP flows', d))
      for (const f of list) {
        console.log(`  ${utc(f.time)}  ${f.method || '-'} ${f.status ?? '(no response)'} ${clip(f.url, max)}  flow=${f.flowId}`)
        if (f.requestBody) console.log(`      request:  ${f.requestBody}`)
        if (f.responseBody) console.log(`      response: ${f.responseBody}`)
      }
      console.log(pageLine(d, againCommand()))
      break
    }

    case 'deconflict': {
      const target = positional[0]
      if (!target) fail('Usage: redlog-cli deconflict <ip|domain> [--since T] [--before T] [--limit N] [--cursor C] [--json|--csv]')
      const params = new URLSearchParams()
      params.set('target_id', target)
      const since = parseTimeFlag(flags.since, 'since')
      const before = parseTimeFlag(flags.before, 'before')
      if (since !== undefined) params.set('since', String(since))
      if (before !== undefined) params.set('before', String(before))
      if (since !== undefined && before !== undefined && since > before) fail('--since is after --before')
      pageParams(params, flags, 200, 1000)
      const res = await request('GET', `/api/deconflict?${params}`)
      const d = res.data
      const max = intFlag(flags['max-chars'], 'max-chars', flags.json || flags.csv ? 2000 : 80, MAX_CHARS_CAP)
      const rows = (d.rows || []).map((r) => ({ ...r, command: clip(r.command, max, `redlog-cli query event:${r.eventId} --max-chars ${MAX_CHARS_CAP}`), url: clip(r.url, max) }))
      if (flags.json) {
        console.log(JSON.stringify({ target: d.target, columns: d.columns, count: rows.length, excluded: d.excluded || 0, hasMore: !!d.hasMore, nextCursor: d.nextCursor || null, rows }))
        break
      }
      if (flags.csv) {
        // The cells src/core/deconflict.ts writes, cut to --max-chars: a cell a
        // spreadsheet would run (leading = + - @, tab or CR) is quoted behind an
        // apostrophe, as the route's CSV does.
        const cell = (v) => {
          const inert = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
          return inert !== v || /[",\r\n]/.test(inert) ? `"${inert.replace(/"/g, '""')}"` : inert
        }
        console.log(d.columns.join(','))
        for (const r of rows) console.log(d.columns.map((c) => cell(String(r[c] ?? ''))).join(','))
        if (d.hasMore) console.error(pageLine(d, againCommand()))
        break
      }
      const range = `${since !== undefined ? utc(since) : 'start'} .. ${before !== undefined ? utc(before) : 'now'}`
      console.log(`${countLine(rows.length, `actions on ${target}`, d)}, ${range}, UTC, newest first`)
      if (rows.length > 0) {
        const head = ['TIME (UTC)', 'SOURCE IP', 'OPERATOR', 'TOOL', 'COMMAND', 'URL']
        const cells = rows.map((r) => [r.timeUtc.replace('.000Z', 'Z'), r.sourceIp || '-', r.operator, r.tool, r.command, r.url || '-'])
        const width = head.map((h, i) => Math.min(Math.max(h.length, ...cells.map((c) => c[i].length)), i === 4 ? max : 40))
        const line = (c) => c.map((v, i) => (i === c.length - 1 ? v : v.padEnd(width[i]))).join('  ')
        console.log(line(head))
        for (const c of cells) console.log(line(c))
      }
      console.log(pageLine(d, againCommand()))
      break
    }

    case 'body': {
      const sha = positional[0]
      if (!sha || !/^[a-f0-9]{64}$/.test(sha)) fail('Usage: redlog-cli body <sha256> [--offset N] [--bytes N] (64 lowercase hex characters)')
      const offset = intFlag(flags.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, 0)
      const size = intFlag(flags.bytes, 'bytes', 4000, MAX_CHARS_CAP)
      const res = await request('GET', `/api/http-body/${sha}`)
      const text = typeof res.data.data === 'string' ? res.data.data : ''
      const end = Math.min(text.length, offset + size)
      console.log(`body ${sha}: characters ${offset}..${end} of ${text.length}${res.data.redacted ? ' (masked by the delivery policy)' : ''}`)
      if (offset < text.length) console.log(text.slice(offset, end))
      console.log(end < text.length ? `more: redlog-cli body ${sha} --offset ${end} --bytes ${size}` : 'end: this is the last part')
      break
    }

    default:
      console.error(`Unknown command: ${command}. Run "redlog-cli help" for usage.`)
      process.exit(1)
  }
}

main().catch((err) => {
  console.error('Fatal:', err.message)
  process.exit(1)
})
