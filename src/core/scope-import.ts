// Burp Suite and Caido scope files on the create-project card (#175).
//
// The operator has usually written the engagement's scope once already, in
// their proxy. This reads that file into the same two lists a RedLog profile
// carries (`scope.targets`, `scope.excludeTargets`) so it is not typed twice.
//
// RedLog's scope is host-level. A proxy rule can also limit a protocol, a port
// or a path; those limits are not carried over, and the card says how many
// rules had one (`narrowed`), so nobody believes a path rule came across. A
// rule whose host cannot be said as a RedLog entry (a regex RedLog has no word
// for, a glob in the middle of a name) is not guessed at: it is left out and
// named (`skipped`). Every entry that does come across passes the one entry
// grammar (core/scope-entry).
//
// Shapes read:
//   Burp, Target ▸ Scope ▸ "Save options" / project options JSON:
//     { target: { scope: { advanced_mode, include: [...], exclude: [...] } } }
//     advanced rules: { enabled, protocol, host, port, file } (regexes)
//     simple rules:   { enabled, prefix, include_subdomains? }
//   Burp, older exports: { target: { scope: [{ host }] } }
//   Caido scope preset: { allowlist: string[], denylist: string[] } (host
//     globs), alone or as a one-element list.
//
// Pure, and free of fs, because the renderer imports it too.

import { isScopeEntry } from './scope-entry'

export type ScopeFormat = 'burp' | 'caido'

export interface ForeignScope {
  format: ScopeFormat
  targets: string[]
  excludeTargets: string[]
  /** Rule hosts that have no RedLog spelling, as the file wrote them. */
  skipped: string[]
  /** Rules that came across, but whose protocol, port or path limit did not. */
  narrowed: number
}

export type ForeignScopeRead =
  | { ok: true; scope: ForeignScope }
  /** Recognised, but nothing in it could be said as a RedLog entry. */
  | { ok: false; failure: { code: 'unconvertible'; format: ScopeFormat; skipped: string[] } }
  /** A Caido list with several presets: which one is the engagement's is the
   *  operator's to say, so none is picked. */
  | { ok: false; failure: { code: 'presets'; count: number } }

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Burp writes host rules as Java regexes. The common ones have a RedLog
 *  spelling: `^www\.example\.com$`, `^.*\.example\.com$`,
 *  `^(.*\.)?example\.com$`, `\Qexample.com\E`. Anything else is null. */
export function burpHostToEntry(regex: string): string | null {
  let s = regex.trim()
  const quoted = /^\^?\\Q(.*)\\E\$?$/.exec(s)
  if (quoted) return isScopeEntry(quoted[1]) ? quoted[1] : null
  s = s.replace(/^\^/, '').replace(/\$$/, '')
  let wildcard = false
  for (const prefix of ['(.*\\.)?', '(?:.*\\.)?', '.*\\.', '.*']) {
    if (s.startsWith(prefix)) { s = s.slice(prefix.length); wildcard = true; break }
  }
  // What is left must be a literal: escaped dots and hyphens only.
  if (/[\\][^.-]|[\[\](){}|+?*^$]/.test(s)) return null
  s = s.replace(/\\([.-])/g, '$1')
  if (wildcard && s.startsWith('.')) s = s.slice(1)
  if (!s) return null
  const entry = wildcard ? `*.${s}` : s
  return isScopeEntry(entry) ? entry : null
}

/** A rule that says "any path" or "any port" says nothing RedLog drops. */
// '', '.*', '^.*', '^.*$', '/.*', '^/.*', '^/.*$', '^/', 'any'
const isAny = (v: unknown): boolean => /^(?:\^?\/?\.\*\$?|\^\/|any)?$/i.test(str(v).trim())
const limits = (rule: Record<string, unknown>): boolean =>
  !isAny(rule.file) || !isAny(rule.port) || !isAny(rule.protocol)

interface Converted { entries: string[]; skipped: string[]; narrowed: number }

function burpRules(rules: unknown): Converted {
  const out: Converted = { entries: [], skipped: [], narrowed: 0 }
  if (!Array.isArray(rules)) return out
  for (const rule of rules) {
    if (!isRecord(rule) || rule.enabled === false) continue
    if (typeof rule.prefix === 'string') {
      let url: URL
      try { url = new URL(rule.prefix.includes('://') ? rule.prefix : `http://${rule.prefix}`) } catch { out.skipped.push(rule.prefix); continue }
      const host = url.hostname.replace(/^\[|\]$/g, '')
      const entry = rule.include_subdomains === true ? `*.${host}` : host
      if (!isScopeEntry(entry)) { out.skipped.push(rule.prefix); continue }
      out.entries.push(entry)
      if ((url.pathname && url.pathname !== '/') || url.port) out.narrowed++
      continue
    }
    const host = str(rule.host)
    if (!host) continue
    const entry = burpHostToEntry(host)
    if (!entry) { out.skipped.push(host); continue }
    out.entries.push(entry)
    if (limits(rule)) out.narrowed++
  }
  return out
}

function caidoRules(globs: unknown): Converted {
  const out: Converted = { entries: [], skipped: [], narrowed: 0 }
  if (!Array.isArray(globs)) return out
  for (const g of globs) {
    if (typeof g !== 'string' || !g.trim()) continue
    const entry = g.trim()
    ;(isScopeEntry(entry) ? out.entries : out.skipped).push(entry)
  }
  return out
}

const unique = (xs: string[]): string[] => [...new Set(xs)]

function finish(format: ScopeFormat, include: Converted, exclude: Converted): ForeignScopeRead {
  const scope: ForeignScope = {
    format,
    targets: unique(include.entries),
    excludeTargets: unique(exclude.entries),
    skipped: unique([...include.skipped, ...exclude.skipped]),
    narrowed: include.narrowed + exclude.narrowed
  }
  if (scope.targets.length === 0 && scope.excludeTargets.length === 0) {
    return { ok: false, failure: { code: 'unconvertible', format, skipped: scope.skipped } }
  }
  return { ok: true, scope }
}

/** Null when `data` is neither a Burp nor a Caido scope: the caller then reads
 *  it as a RedLog profile and names what is wrong with it as one. */
export function readForeignScope(data: unknown): ForeignScopeRead | null {
  if (Array.isArray(data) && data.length > 0 && data.every((p) => isRecord(p) && ('allowlist' in p || 'denylist' in p))) {
    if (data.length > 1) return { ok: false, failure: { code: 'presets', count: data.length } }
    return readForeignScope(data[0])
  }
  if (!isRecord(data)) return null
  if ('allowlist' in data || 'denylist' in data) {
    return finish('caido', caidoRules(data.allowlist), caidoRules(data.denylist))
  }
  const target = data.target
  if (!isRecord(target)) return null
  const scope = target.scope
  if (Array.isArray(scope)) return finish('burp', burpRules(scope), burpRules([]))
  if (isRecord(scope) && ('include' in scope || 'exclude' in scope)) {
    return finish('burp', burpRules(scope.include), burpRules(scope.exclude))
  }
  return null
}
