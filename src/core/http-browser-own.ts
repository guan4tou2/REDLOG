import { getReadonlyDB } from './db/index'
import { HTTP_AGENT } from './activity-projection'
import { SCOPE_KEY_SQL } from './alert/scope-signal'
import { normalizeSubject } from './scope-evaluator'

/** Who asked for a stored HTTP request, judged from its request headers alone
 *  (never from the host's name):
 *  - `not-browser`: no `User-Agent` starting with `Mozilla/`.
 *  - `page`: a page or the operator asked for it. It has a `Referer`, or
 *    `Sec-Fetch-Dest: document`, or `Sec-Fetch-User`, or a `Sec-Fetch-Site`
 *    other than `none`, or `Upgrade-Insecure-Requests`. The last one is what
 *    marks a typed address over plain HTTP, where no `Sec-Fetch-*` is sent.
 *  - `own`: a browser User-Agent and none of the above: the browser asked on
 *    its own. An `Origin` header does not matter.
 *  Malformed input is `not-browser`. */
export type RequestInitiator = 'own' | 'page' | 'not-browser'

export function classifyRequestInitiator(headers: unknown): RequestInitiator {
  if (!Array.isArray(headers)) return 'not-browser'
  const seen = new Map<string, string>()
  for (const pair of headers) {
    if (!Array.isArray(pair) || pair.length !== 2) continue
    const [name, value] = pair
    if (typeof name !== 'string' || typeof value !== 'string') continue
    const key = name.toLowerCase()
    if (!seen.has(key)) seen.set(key, value)
  }
  if (!/^mozilla\//i.test(seen.get('user-agent') ?? '')) return 'not-browser'
  const site = seen.get('sec-fetch-site')
  if (seen.has('referer') || seen.get('sec-fetch-dest')?.toLowerCase() === 'document' ||
    seen.has('sec-fetch-user') || seen.has('upgrade-insecure-requests') ||
    (site !== undefined && site.toLowerCase() !== 'none')) return 'page'
  return 'own'
}

export interface BrowserOwnHost { host: string; requests: number }
/** What `http:backgroundHosts` answers; `ok: false` means show nothing. */
export type BackgroundHostsReply = { ok: true; hosts: BrowserOwnHost[]; requests: number } | { ok: false }

const START = 'http_request_start'
/** A host name or address and nothing a rule list reads as syntax (`*`, `/`). */
const PLAIN_HOST = /^[a-z0-9._:-]{1,253}$/
const SHELL = 'shell'
const COMMAND_START = 'command_start'

/**
 * Hosts whose every stored request was the browser's own (at least one), and
 * that no shell command named as its target. Reads both tiers, like
 * `aggregateTargets`. Scope is not applied here: the main process drops hosts
 * that are in scope, excluded or already non-work.
 *
 * The host is captured text and ends up in a rule list, where `*` is a
 * wildcard: only a plain host name or address is ever offered.
 */
export function browserOwnHostCandidates(): BrowserOwnHost[] {
  const db = getReadonlyDB()
  const hosts = new Map<string, { requests: number; other: boolean }>()
  for (const table of ['events', 'events_logged']) {
    const rows = db.prepare(`
      SELECT json_extract(data, '$.host') AS host, json_extract(data, '$.request_headers') AS headers
      FROM ${table} WHERE agent_type = ? AND subtype = ?
    `).iterate(HTTP_AGENT, START) as IterableIterator<{ host: unknown; headers: unknown }>
    for (const row of rows) {
      if (typeof row.host !== 'string') continue
      // The form scope rules compare by, so `Example.com.` and `example.com` are one host.
      const host = normalizeSubject(row.host)
      if (!PLAIN_HOST.test(host)) continue
      let parsed: unknown = null
      if (typeof row.headers === 'string') { try { parsed = JSON.parse(row.headers) } catch { /* malformed */ } }
      const entry = hosts.get(host) ?? { requests: 0, other: false }
      entry.requests++
      if (classifyRequestInitiator(parsed) !== 'own') entry.other = true
      hosts.set(host, entry)
    }
  }
  const named = new Set<string>()
  for (const table of ['events', 'events_logged']) {
    const rows = db.prepare(`
      SELECT DISTINCT ${SCOPE_KEY_SQL[SHELL]} AS target
      FROM ${table} WHERE agent_type = ? AND subtype = ?
    `).iterate(SHELL, COMMAND_START) as IterableIterator<{ target: unknown }>
    for (const { target } of rows) {
      if (typeof target === 'string' && target) named.add(normalizeSubject(target))
    }
  }
  return [...hosts]
    .filter(([host, entry]) => !entry.other && !named.has(host))
    .map(([host, entry]) => ({ host, requests: entry.requests }))
    .sort((a, b) => b.requests - a.requests || (a.host < b.host ? -1 : a.host > b.host ? 1 : 0))
}
