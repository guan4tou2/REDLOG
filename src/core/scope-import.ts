// Burp Suite and Caido scope files (#175, #176).
//
// The operator has usually written the engagement's scope once already, in
// their proxy. This reads that file into the two lists a RedLog scope carries
// (`targets`, `excludeTargets`) so it is not typed twice.
//
// Only what RedLog's matcher (core/scope-evaluator) says EXACTLY comes across.
// RedLog's scope is a set of hosts; a proxy rule can say more (a protocol, a
// port, a path) or say it in a language RedLog has no word for (a regex, a
// glob). Such a rule is never approximated: it is returned in `refused` with
// the rule as the file wrote it and the reason, so the operator sees it and can
// decide. A disabled rule is refused too, as `disabled`.
//
// Burp rules are regexes. They are read, never compiled or run: a hostile
// pattern costs one linear scan of a string no longer than MAX_FIELD_CHARS.
//
// How Burp applies them was measured, not assumed (Burp Suite Community
// 2026.1.5, headless, its proxy set to drop out-of-scope requests, macOS,
// 2026-12-25): the host regex is searched for, not matched whole
// (`unanch\.test` lets `xunanch.test.y` through), and without regard to case;
// `^.*\.sub\.test$` lets `a.sub.test` through and drops `sub.test`; a URL
// prefix in simple mode is a string prefix (`plain.test` lets
// `plain.test.evil` through, with or without "include subdomains"), and
// `host/` only covers the default port. So no simple-mode rule is a set of
// hosts, and none is imported.
//
// Exact translations:
//   Burp advanced (`host` regex; protocol any, port and file any)
//     ^www\.example\.com$           www.example.com
//     ^\Qwww.example.com\E$         www.example.com
//     ^(.*\.)?example\.com$         *.example.com (RedLog's wildcard includes
//     ^(?:.*\.)?example\.com$        the bare domain, and so does this regex)
//     ^.*\.example\.com$            subdomains only, see below
//     10.1.1.0/24                   10.1.1.0/24 (Burp's "IP range")
//   Burp simple (`prefix` URL)   never: see above
//   Caido (`allowlist` / `denylist` host globs)
//     example.com, 10.0.0.5         as written
//     *.example.com                 subdomains only, see below
//
// "Subdomains only" has no RedLog spelling, because `*.example.com` also
// matches example.com. It becomes `*.example.com` when the bare domain is in
// the same list already (in this file or in the scope it is merged into), since
// the union is then exactly the same set; otherwise it is refused. That pairing
// needs the current scope, so it happens in planScopeImport.
//
// Shapes read:
//   Burp, project options JSON (Settings > Project > Scope, or the settings
//   library):  { target: { scope: { advanced_mode, include: [...], exclude: [...] } } }
//     advanced rules: { enabled, protocol, host, port, file }
//     simple rules:   { enabled, prefix, include_subdomains? }
//   Caido: { name?, allowlist: string[], denylist: string[] }, alone or as a
//   one-element list. Caido documents no scope-preset export (checked
//   2026-12-25); this is the shape of a scope in its config file and SDK.
//
// Pure, and free of fs, because the renderer imports it too.

import { isScopeEntry } from './scope-entry'
import { matchPattern } from './scope-evaluator'

export type ScopeFormat = 'burp' | 'caido'
export type ScopeList = 'include' | 'exclude'

/** Why a rule did not come across. */
export type RefusalReason =
  /** switched off in the file */
  | 'disabled'
  /** limited to HTTP or HTTPS; RedLog scope covers every protocol */
  | 'protocol'
  /** limited to some ports; RedLog scope covers every port */
  | 'port'
  /** limited to some paths; RedLog scope covers every path */
  | 'path'
  /** a Burp URL prefix, which also covers longer host names */
  | 'prefix'
  /** matches every host */
  | 'anyHost'
  /** a regex without ^ and $: Burp searches for it, so longer host names match too */
  | 'unanchored'
  /** a regex that is not one literal host */
  | 'regex'
  /** a Burp IP range that is not a CIDR block */
  | 'ipRange'
  /** a glob other than a leading `*.` */
  | 'glob'
  /** subdomains without the bare domain, which RedLog cannot say */
  | 'subdomainsOnly'
  /** a literal that is not a host, IP or CIDR block */
  | 'notHost'
  /** not a rule of the kind the file is (wrong type, missing field) */
  | 'malformed'
  /** a field longer than MAX_FIELD_CHARS */
  | 'tooLong'

export interface RefusedRule {
  list: ScopeList
  /** The rule as the file wrote it, shortened to MAX_SHOWN_CHARS. */
  rule: string
  reason: RefusalReason
}

/** A "subdomains only" rule, waiting for planScopeImport to pair it. */
export interface SubdomainRule { list: ScopeList; domain: string; rule: string }

export interface ForeignScope {
  format: ScopeFormat
  targets: string[]
  excludeTargets: string[]
  subdomainsOnly: SubdomainRule[]
  refused: RefusedRule[]
  /** Rules past MAX_RULES, not read at all. */
  unread: number
}

export type ForeignScopeRead =
  | { ok: true; scope: ForeignScope }
  /** A Caido list with several presets: which one is the engagement's is the
   *  operator's to say, so none is picked. */
  | { ok: false; failure: { code: 'presets'; count: number } }

/** Rules read from one file, include and exclude together. */
export const MAX_RULES = 5000
/** A host, port or file field longer than this is refused unread. */
export const MAX_FIELD_CHARS = 512
const MAX_SHOWN_CHARS = 160

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Own properties only: a file's `__proto__` or `constructor` key is data. */
const own = (o: Record<string, unknown>, k: string): unknown =>
  Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined

const shown = (s: string): string => (s.length > MAX_SHOWN_CHARS ? `${s.slice(0, MAX_SHOWN_CHARS)}…` : s)

/** One host literal: letters, digits, `_`, `-`, and `.` only where escaped.
 *  Burp compares hosts without regard to case, and so does RedLog. */
const LITERAL_RE = /^(?:[a-z0-9_-]|\\[.-])+$/i
const unescape = (s: string): string => s.replace(/\\([.-])/g, '$1').toLowerCase()

type HostRead =
  | { kind: 'entry'; entry: string }
  | { kind: 'subdomains'; domain: string }
  | { kind: 'refused'; reason: RefusalReason }

const asEntry = (entry: string): HostRead =>
  isScopeEntry(entry) ? { kind: 'entry', entry } : { kind: 'refused', reason: 'notHost' }

/** Burp's "Host or IP range" field, read as RedLog would have to match it. */
export function readBurpHost(raw: string): HostRead {
  const s = raw.trim()
  if (s.length > MAX_FIELD_CHARS) return { kind: 'refused', reason: 'tooLong' }
  if (s === '' || /^\^?\.\*\$?$/.test(s)) return { kind: 'refused', reason: 'anyHost' }
  // Burp's IP ranges: a CIDR block is RedLog's own syntax; a dashed range
  // (`10.1.1-20.1-127`) is not.
  if (/^[\d.]+\/\d{1,2}$/.test(s)) return asEntry(s)
  if (/^[\d.-]+$/.test(s) && s.includes('-')) return { kind: 'refused', reason: 'ipRange' }
  if (!s.startsWith('^') || !s.endsWith('$') || s.endsWith('\\$')) return { kind: 'refused', reason: 'unanchored' }
  const body = s.slice(1, -1)
  const quoted = /^\\Q([^\\]*)\\E$/.exec(body)
  if (quoted) return asEntry(quoted[1].toLowerCase())
  for (const prefix of ['(.*\\.)?', '(?:.*\\.)?']) {
    if (body.startsWith(prefix)) {
      const rest = body.slice(prefix.length)
      return LITERAL_RE.test(rest) ? asEntry(`*.${unescape(rest)}`) : { kind: 'refused', reason: 'regex' }
    }
  }
  if (body.startsWith('.*\\.')) {
    const rest = body.slice(4)
    if (!LITERAL_RE.test(rest)) return { kind: 'refused', reason: 'regex' }
    const domain = unescape(rest)
    return isScopeEntry(`*.${domain}`) ? { kind: 'subdomains', domain } : { kind: 'refused', reason: 'notHost' }
  }
  return LITERAL_RE.test(body) ? asEntry(unescape(body)) : { kind: 'refused', reason: 'regex' }
}

/** A port or file regex that matches every port or path, whether Burp anchors
 *  it or searches with it. */
const ANY_PORT: readonly string[] = Object.freeze(['', '.*', '^.*', '.*$', '^.*$'])
// Every path begins with `/`, and Burp searches for the regex, so `^/` and
// `/` also match every path (measured: `^/` let `/deep/path` through).
const ANY_FILE: readonly string[] = Object.freeze([...ANY_PORT, '/', '^/', '/.*', '^/.*', '/.*$', '^/.*$'])
const ANY_PROTOCOL: readonly string[] = Object.freeze(['', 'any'])

interface Read {
  entries: Record<ScopeList, string[]>
  subdomainsOnly: SubdomainRule[]
  refused: RefusedRule[]
}

function describeAdvanced(rule: Record<string, unknown>): string {
  const parts: string[] = []
  for (const k of ['protocol', 'host', 'port', 'file']) {
    const v = own(rule, k)
    if (typeof v === 'string' && v !== '' && !(k === 'protocol' && v === 'any')) parts.push(`${k} ${v}`)
  }
  return shown(parts.join(', ') || '(empty rule)')
}

/** A rule that is not a rule, named by what it is. Not serialised: a hostile
 *  value is shown only as far as its type and a short string form. */
function malformedText(rule: unknown): string {
  if (rule === null) return 'null'
  if (Array.isArray(rule)) return '(list)'
  if (typeof rule === 'object') return '(object)'
  return shown(String(rule))
}

function readBurpRule(rule: unknown, list: ScopeList, out: Read): void {
  if (!isRecord(rule)) { out.refused.push({ list, rule: malformedText(rule), reason: 'malformed' }); return }
  const enabled = own(rule, 'enabled')
  const prefix = own(rule, 'prefix')
  const text = typeof prefix === 'string' ? shown(prefix) : describeAdvanced(rule)
  const refuse = (reason: RefusalReason): void => { out.refused.push({ list, rule: text, reason }) }
  if (enabled !== undefined && typeof enabled !== 'boolean') return refuse('malformed')
  if (enabled === false) return refuse('disabled')

  let host: HostRead
  if (typeof prefix === 'string') {
    host = readBurpPrefix(prefix, own(rule, 'include_subdomains'))
  } else {
    const fields = ['protocol', 'host', 'port', 'file'].map((k) => own(rule, k))
    if (fields.some((v) => v !== undefined && typeof v !== 'string')) return refuse('malformed')
    const [protocol = '', hostRe, port = '', file = ''] = fields as Array<string | undefined>
    if (typeof hostRe !== 'string') return refuse('malformed')
    if ([port, file].some((v) => v.length > MAX_FIELD_CHARS)) return refuse('tooLong')
    if (!ANY_PROTOCOL.includes(protocol.trim().toLowerCase())) return refuse('protocol')
    if (!ANY_PORT.includes(port.trim())) return refuse('port')
    if (!ANY_FILE.includes(file.trim())) return refuse('path')
    host = readBurpHost(hostRe)
  }
  if (host.kind === 'refused') return refuse(host.reason)
  if (host.kind === 'subdomains') { out.subdomainsOnly.push({ list, domain: host.domain, rule: text }); return }
  out.entries[list].push(host.entry)
}

/** A simple-mode URL prefix: never a set of hosts (see the header). The
 *  reason names the narrowest limit it has. */
function readBurpPrefix(prefix: string, subdomains: unknown): HostRead {
  const s = prefix.trim()
  if (s.length > MAX_FIELD_CHARS) return { kind: 'refused', reason: 'tooLong' }
  if (subdomains !== undefined && typeof subdomains !== 'boolean') return { kind: 'refused', reason: 'malformed' }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return { kind: 'refused', reason: 'protocol' }
  const slash = s.indexOf('/')
  const hostPort = slash === -1 ? s : s.slice(0, slash)
  if (slash !== -1 && s.slice(slash) !== '/') return { kind: 'refused', reason: 'path' }
  if (/:\d*$/.test(hostPort) && !hostPort.startsWith('[')) return { kind: 'refused', reason: 'port' }
  if (/[*?]/.test(hostPort)) return { kind: 'refused', reason: 'glob' }
  if (!hostPort) return { kind: 'refused', reason: 'malformed' }
  // `host/` stops at the default port; a bare `host` runs on into longer names.
  return { kind: 'refused', reason: slash === -1 ? 'prefix' : 'port' }
}

function readCaidoGlob(glob: unknown, list: ScopeList, out: Read): void {
  if (typeof glob !== 'string') { out.refused.push({ list, rule: malformedText(glob), reason: 'malformed' }); return }
  const g = glob.trim()
  const refuse = (reason: RefusalReason): void => { out.refused.push({ list, rule: shown(g), reason }) }
  if (!g) return
  if (g.length > MAX_FIELD_CHARS) return refuse('tooLong')
  if (/^[*?.]+$/.test(g)) return refuse('anyHost')
  if (g.startsWith('*.') && !/[*?]/.test(g.slice(2))) {
    const domain = g.slice(2).toLowerCase()
    if (!isScopeEntry(g.toLowerCase())) return refuse('notHost')
    out.subdomainsOnly.push({ list, domain, rule: shown(g) })
    return
  }
  if (/[*?]/.test(g)) return refuse('glob')
  const read = asEntry(g.toLowerCase())
  if (read.kind === 'entry') out.entries[list].push(read.entry)
  else refuse(read.kind === 'refused' ? read.reason : 'notHost')
}

const unique = (xs: string[]): string[] => [...new Set(xs)]

function readAll(format: ScopeFormat, include: unknown, exclude: unknown): ForeignScope {
  const out: Read = { entries: { include: [], exclude: [] }, subdomainsOnly: [], refused: [] }
  const lists: Array<[ScopeList, unknown[]]> = [
    ['include', Array.isArray(include) ? include : []],
    ['exclude', Array.isArray(exclude) ? exclude : []]
  ]
  let budget = MAX_RULES
  let unread = 0
  for (const [list, rules] of lists) {
    for (const rule of rules) {
      if (budget-- <= 0) { unread++; continue }
      if (format === 'burp') readBurpRule(rule, list, out)
      else readCaidoGlob(rule, list, out)
    }
  }
  return {
    format,
    targets: unique(out.entries.include),
    excludeTargets: unique(out.entries.exclude),
    subdomainsOnly: out.subdomainsOnly,
    refused: out.refused,
    unread
  }
}

const isCaidoScope = (v: unknown): v is Record<string, unknown> =>
  isRecord(v) && (own(v, 'allowlist') !== undefined || own(v, 'denylist') !== undefined)

/** Null when `data` is neither a Burp nor a Caido scope: the caller then reads
 *  it as a RedLog profile and names what is wrong with it as one. */
export function readForeignScope(data: unknown): ForeignScopeRead | null {
  if (Array.isArray(data) && data.length > 0 && data.every(isCaidoScope)) {
    if (data.length > 1) return { ok: false, failure: { code: 'presets', count: data.length } }
    return readForeignScope(data[0])
  }
  if (!isRecord(data)) return null
  if (isCaidoScope(data)) return { ok: true, scope: readAll('caido', own(data, 'allowlist'), own(data, 'denylist')) }
  const target = own(data, 'target')
  if (!isRecord(target)) return null
  const scope = own(target, 'scope')
  if (isRecord(scope) && (own(scope, 'include') !== undefined || own(scope, 'exclude') !== undefined)) {
    return { ok: true, scope: readAll('burp', own(scope, 'include'), own(scope, 'exclude')) }
  }
  return null
}

export interface ScopeLists { targets: string[]; excludeTargets: string[] }

/** What confirming an import would add to `current`, and what it would not. */
export interface ScopeImportPlan {
  format: ScopeFormat
  addTargets: string[]
  addExcludes: string[]
  /** Rules whose host is already in the list, so nothing is added for them. */
  alreadyListed: number
  refused: RefusedRule[]
  unread: number
}

/** Pair the subdomain-only rules, drop what `current` already has, and say
 *  what is left to add. Pure: nothing is written. */
export function planScopeImport(scope: ForeignScope, current: ScopeLists): ScopeImportPlan {
  const refused = [...scope.refused]
  const wanted: Record<ScopeList, string[]> = { include: [...scope.targets], exclude: [...scope.excludeTargets] }
  const have: Record<ScopeList, string[]> = { include: current.targets, exclude: current.excludeTargets }
  let alreadyListed = 0
  for (const sub of scope.subdomainsOnly) {
    const lists = [...have[sub.list], ...wanted[sub.list]]
    // Already covered by a wildcard: the rule adds no host.
    if (lists.some((e) => e.startsWith('*.') && matchPattern(`x.${sub.domain}`, e) && matchPattern(sub.domain, e))) { alreadyListed++; continue }
    // The bare domain is listed, so adding the wildcard adds exactly the subdomains.
    if (lists.some((e) => !e.startsWith('*.') && !e.includes('/') && matchPattern(sub.domain, e) && matchPattern(e, sub.domain))) {
      wanted[sub.list].push(`*.${sub.domain}`)
      continue
    }
    refused.push({ list: sub.list, rule: sub.rule, reason: 'subdomainsOnly' })
  }
  const fresh = (list: ScopeList): string[] => {
    const out: string[] = []
    for (const e of unique(wanted[list])) {
      if (have[list].includes(e)) alreadyListed++
      else out.push(e)
    }
    return out
  }
  return { format: scope.format, addTargets: fresh('include'), addExcludes: fresh('exclude'), alreadyListed, refused, unread: scope.unread }
}

/** The lists after confirming `plan`: current first, additions after. */
export function applyScopeImport(plan: ScopeImportPlan, current: ScopeLists): ScopeLists {
  return {
    targets: [...current.targets, ...plan.addTargets.filter((e) => !current.targets.includes(e))],
    excludeTargets: [...current.excludeTargets, ...plan.addExcludes.filter((e) => !current.excludeTargets.includes(e))]
  }
}
