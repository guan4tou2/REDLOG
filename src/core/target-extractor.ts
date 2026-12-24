import { runBoundedRules } from './bounded-regex'
import { isIPv6 } from './scope-evaluator'
import { commandStart, firstOperand, shellTokens, simpleCommands, type PrefixOptions } from './shell-words'

export { firstSimpleCommand, literalCommandWords, simpleCommands } from './shell-words'

// The host of a URL, past any `user:password@` in front of it: read without
// that, `http://admin:secret@10.0.0.9/` names "admin" as the target. A
// bracketed IPv6 literal is left as `[`, which validHost refuses: no target
// rather than half of one.
const URL_RE = /https?:\/\/(?:[^/@\s]*@)?([^/:?#\s]+)/i
const NON_HOST = /[$`*?{}<>()[\]'"\s]/
// File extensions, for "the file an option names is not a target". Tool
// agnostic, and no real top-level domain is in it (`sh py pl md rs so ps zip`
// are): a list that dropped `example.pl` would lose a target to avoid a guess.
const FILE_EXTENSION = /\.(?:txt|log|html?|xml|json|ya?ml|csv|tsv|pdf|conf|cfg|ini|pem|key|crt|der|pfx|p12|ppk|ovpn|kdbx|pcap|pcapng|cap|nmap|gnmap|out|lst|list|dic|rules|hash|pot|kirbi|ccache|bak|db|sqlite|png|jpe?g|gif|gz|tgz|tar|exe|dll|bin|dmp)$/i
const IP_RE = /\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?:\/\d{1,2})?)\b/
const DOMAIN_RE = /\b([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z]{2,})+)\b/


// The EXTRACTION MECHANISMS are generic, named strategies that live in core (a
// shared library); the TOOL KNOWLEDGE — which command targets which host — is
// declarative data that lives OUTSIDE core, in the bundled `builtin-tools` pack
// (E1 Option B, docs/design/DESIGN-E1-target-extractor-plugins.md). Core no longer
// carries any per-tool table at all: at startup `initPlugins()` registers the
// pack's rows through the same `registerTargetExtractors` path any plugin uses,
// so built-ins and third-party extractors are one uniform list. Disabling the
// pack removes the built-in rows; a plugin can override them (user source wins
// over bundled). The only host recognition left in core is the generic
// "command carries an explicit URL" fallback. target-extractor.test.ts loads
// the bundled pack in setup and is the behaviour guard.

/** A named extraction mechanism: given command text, return a host or null.
 *  `param` carries a flag name for the flag-based strategies. */
type Strategy = (cmd: string, param?: string) => string | null

// `flag` is a flag name taken from a manifest (`param`), so it is matched
// literally: as a pattern it could be one that never finishes, or one that
// does not compile and throws out of the ingest path.
const flagVal = (cmd: string, flag: string): string | null =>
  cmd.match(new RegExp(`${flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+["']?([^\\s"']+)`))?.[1] ?? null

const SSH_OPTIONS: PrefixOptions = {
  switches: [...'46AaCfGgKkMNnqsTtVvXxYy'].map(flag => '-' + flag),
  values: [...'BbcDEeFIiJLlmOoPpQRSWw'].map(flag => '-' + flag)
}

/** Read only the destination operand from a recorded SSH command. Option
 * values may name a jump host and the remote command may name other hosts. */
function sshDestination(command: string): string | null {
  const words = [...shellTokens(command)]
  const start = firstOperand(words, 1, SSH_OPTIONS)
  const operand = start === null ? undefined : words[start]
  if (operand?.kind !== 'word') return null
  const destination = unquote(operand.text)
  if (/^ssh:\/\//i.test(destination)) {
    try {
      const url = new URL(destination)
      return url.hostname.replace(/^\[|\]$/g, '') || null
    } catch { return null }
  }
  const host = destination.slice(destination.lastIndexOf('@') + 1)
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (isIPv6(address)) return address
  return /^[a-z0-9][a-z0-9_.-]*$/i.test(host) ? host : null
}

const PROXY_WRAPPER_OPTIONS: PrefixOptions = { switches: ['-q'], values: ['-f'] }

/** Interpret a recorded wrapper's inner command with that tool's own rule. */
function wrappedTarget(command: string): string | null {
  const words = [...shellTokens(command)]
  let start = commandStart(words)
  if (start === null || !/^proxychains4?$/.test(words[start]?.text ?? '')) return null
  do {
    const next = firstOperand(words, start + 1, PROXY_WRAPPER_OPTIONS)
    if (next === null) return null
    start = commandStart(words, next)
    if (start === null) return null
  } while (/^proxychains4?$/.test(words[start].text))
  return extractBundledTarget(command.slice(words[start].start))
}

export const STRATEGIES: Record<string, Strategy> = {
  sshHost: sshDestination,
  // scp / rsync user@host:path
  afterAt: (a) => a.match(/@([^\s:]+)/)?.[1] ?? null,
  // nmap / masscan / hydra … — the last IP/domain token, skipping flags.
  lastIpOrDomain: (a) => lastIPOrDomain(a),
  // rustscan -a <target>, else last IP/domain.
  rustscanTarget: (a) => a.match(/-a\s+([^\s]+)/)?.[1] ?? lastIPOrDomain(a),
  // curl / wget — a URL host, else IP, else domain.
  urlHost: (a) => extractUrlHost(a),
  // sqlmap -u / wpscan --url — a URL flag value parsed to its host.
  urlFromFlag: (a, param) => { const u = param ? flagVal(a, param) : null; return u ? hostFromUrl(u) : null },
  // nikto -h, evil-winrm -i, bloodhound -d — a flag value, used as-is.
  flagValue: (a, param) => (param ? flagVal(a, param) : null),
  // impacket @host, else last IP/domain.
  impacketHost: (a) => a.match(/@([^\s/:]+)/)?.[1] ?? lastIPOrDomain(a),
  // nc / ncat / socat — first IP, else first domain.
  firstIpOrDomain: (a) => scanArguments(a, 'first'),
  // dig — first non-flag, non-@ domain token.
  digTarget: (a) => scanArguments(a, 'dig'),
  // ldapsearch -h or -H
  ldapHost: (a) => a.match(/-[hH]\s+([^\s]+)/)?.[1] ?? null,
  // metasploit: set RHOSTS <target>
  rhosts: (a) => a.match(/RHOSTS?\s+([^\s]+)/i)?.[1] ?? null,
  proxychainsTarget: wrappedTarget,
  // sshuttle -r [user@]host
  sshuttleHost: (a) => a.match(/-r\s+(?:[^@\s]+@)?([^\s]+)/)?.[1] ?? null,
  // chisel client [scheme://]host
  chiselHost: (a) => a.match(/client\s+(?:https?:\/\/)?([^\s:/]+)/)?.[1] ?? null,
  // ligolo agent -connect host[:port]
  ligoloConnect: (a) => a.match(/-connect\s+([^\s:]+)/)?.[1] ?? null
}

function hostFromUrl(url: string): string | null {
  try {
    return new URL(url.startsWith('http') ? url : `http://${url}`).hostname
  } catch {
    return url.match(URL_RE)?.[1] ?? null
  }
}

function unquote(word: string): string {
  return (word[0] === '"' || word[0] === "'") && word[0] === word.at(-1) ? word.slice(1, -1) : word
}

/** An option, or the name in `name=value`, that says where to send the request
 *  through rather than where to send it: `-x`, `--proxy`, `--preproxy`,
 *  `--upstream-proxy`, `http_proxy=…`. */
const PROXY_OPTION = /^-x$|proxy/i

/** The host of the URL the command is aimed at. The URL an operator's proxy
 *  option carries is never it: in `curl -x http://127.0.0.1:8080 https://target/`
 *  the first URL is their own Burp. Of the rest, a URL that stands on its own
 *  comes before one that follows an option (which may be that option's value,
 *  `--url http://…`, or just come after a switch, `-k https://…`). */
function urlInArguments(args: string): string | null {
  if (!/https?:\/\//i.test(args)) return null
  let afterAnOption: string | null = null
  let option: string | null = null
  for (const token of shellTokens(args)) {
    if (token.kind !== 'word') continue
    const word = unquote(token.text)
    const previous = option
    const name = word.match(/^([\w-]+)=/)?.[1] ?? null
    // `--proxy=URL` has its value with it; the next word is not that value.
    option = word.startsWith('-') && word !== '--' && name === null ? word : null
    const url = name === null ? word : unquote(word.slice(name.length + 1))
    if (!/^https?:\/\//i.test(url)) continue
    if (PROXY_OPTION.test(name ?? previous ?? '')) continue
    const host = url.match(URL_RE)?.[1] ?? null
    if (previous === null && name === null) return host
    afterAnOption ??= host
  }
  return afterAnOption
}

function extractUrlHost(args: string): string | null {
  return urlInArguments(args) ?? scanArguments(args, 'first')
}

function lastIPOrDomain(args: string): string | null {
  return scanArguments(args, 'last')
}

function scanArguments(args: string, mode: 'first' | 'last' | 'dig'): string | null {
  let best: string | null = null
  let bestRank = -1
  let followsOption = false
  let afterProxyOption = false
  let options = true
  let executable = true

  for (const token of shellTokens(args)) {
    if (token.kind !== 'word') continue
    if (executable) {
      executable = false
      continue
    }
    const word = unquote(token.text)
    const optionValue = followsOption
    // The operator's proxy is where the request goes through, not its target.
    const proxy = afterProxyOption || PROXY_OPTION.test(word.match(/^([\w-]+)=/)?.[1] ?? '')
    const option = options && word.startsWith('-') && word !== '--'
    // `--proxy=URL` has its value with it; the next word is not that value.
    followsOption = option && !/^[\w-]+=/.test(word)
    afterProxyOption = followsOption && PROXY_OPTION.test(word)
    if (word === '--') options = false
    if (option || proxy || word === '--' || NON_HOST.test(word)) continue

    const ip = mode === 'dig' ? undefined : word.match(IP_RE)?.[1]
    const domain = mode === 'dig' && word.startsWith('@') ? undefined : word.match(DOMAIN_RE)?.[1]
    if (optionValue && (FILE_EXTENSION.test(word) || (/[\\/]/.test(word) && ip !== word))) continue
    const host = mode === 'dig' && domain ? word : ip ?? domain
    if (!host) continue

    // Positionals precede possible option values. Within each group preserve
    // the strategy's original IP/domain and first/last preferences.
    const rank = (optionValue ? 0 : 2) + (mode === 'first' && ip ? 1 : 0)
    if (rank > bestRank || (rank === bestRank && mode === 'last')) {
      best = host
      bestRank = rank
    }
  }
  return best
}

// Registered extractors (🟢 declarative) — both the bundled `builtin-tools`
// pack and any third-party plugin land here. Each is a cmd matcher plus either
// a named strategy or a single-capture-group regex whose group 1 (or full
// match) is the host.
interface ExternalExtractor {
  cmd: RegExp
  /** Either a regex (single capture group) or a named strategy — exactly one. */
  extract?: RegExp
  strategy?: string
  param?: string
  pluginId: string
  /** v0.9.1: per-extractor identifier — plugin-supplied `name` or the
   *  default `${cmd}#${index}` when omitted. */
  extractorName: string
  /** v0.9.1: optional human description (not used at match time). */
  description?: string
  /** E1 Option B: 'user' extractors override 'bundled' ones (the built-in
   *  pack), so an engagement can teach RedLog a tool the pack gets wrong.
   *  Matches the loader's same-id "user wins over bundled" rule. */
  source: 'bundled' | 'user'
  /** Set when a pattern of this row overran the time bound and was stopped.
   *  Cleared by reloading the plugin, which registers the row afresh. */
  stopped?: 'time_limit'
}
const externalPatterns: ExternalExtractor[] = []
/** The user-plugin rows of `externalPatterns`. They run under a time bound
 *  (bounded-regex.ts, #499); the bundled pack ships with the app and runs
 *  directly. Kept apart so a command with no user rows pays nothing for it. */
let userExtractors: ExternalExtractor[] = []

function refreshUserExtractors(): void {
  userExtractors = externalPatterns.filter((p) => p.source === 'user')
}

function warnStopped(p: ExternalExtractor): void {
  console.warn(`[target-extractor] rule ${p.pluginId}:${p.extractorName} exceeded its time limit and was stopped`)
}

export interface ExtractorRegistration {
  accepted: number
  rejected: Array<{ name: string; reason: string }>
}

export function registerTargetExtractors(
  pluginId: string,
  extractors: Array<{
    cmd: string
    extract?: string
    flags?: string
    strategy?: string
    param?: string
    name?: string
    description?: string
  }>,
  source: 'bundled' | 'user' = 'user'
): ExtractorRegistration {
  let added = 0
  const rejected: ExtractorRegistration['rejected'] = []
  extractors.forEach((e, i) => {
    const extractorName = e.name && e.name.trim() ? e.name.trim() : `${e.cmd}#${i}`
    try {
      // A strategy plugin gets the same mechanism the built-ins use; otherwise
      // fall back to the single-capture-group regex. A row with neither is
      // skipped — and named, because a manifest that loads is not a rule that
      // works (#348).
      if (e.strategy && STRATEGIES[e.strategy]) {
        // `flags` applies to the cmd matcher for strategy rows (the strategy
        // owns its own value extraction) — e.g. the built-in RHOSTS row needs
        // a case-insensitive cmd match.
        externalPatterns.push({ cmd: new RegExp(e.cmd, e.flags), strategy: e.strategy, param: e.param, pluginId, extractorName, description: e.description, source })
        added++
      } else if (e.extract) {
        externalPatterns.push({ cmd: new RegExp(e.cmd), extract: new RegExp(e.extract, e.flags), pluginId, extractorName, description: e.description, source })
        added++
      } else {
        rejected.push({
          name: extractorName,
          reason: e.strategy
            ? `unknown strategy "${e.strategy}"; no target can be extracted`
            : 'needs either `strategy` or `extract`'
        })
      }
    } catch (err) {
      rejected.push({ name: extractorName, reason: (err as Error).message })
    }
  })
  refreshUserExtractors()
  return { accepted: added, rejected }
}

export function unregisterTargetExtractors(pluginId: string): void {
  for (let i = externalPatterns.length - 1; i >= 0; i--) {
    if (externalPatterns[i].pluginId === pluginId) externalPatterns.splice(i, 1)
  }
  refreshUserExtractors()
}

/** v0.9.1: introspect the currently-registered plugin extractors for
 *  Settings ▸ Plugins UI + audit bundle export. */
export function _listExternalTargetExtractors(): Array<{
  pluginId: string
  extractorName: string
  cmd: string
  extract: string
  flags: string
  strategy?: string
  description?: string
  stopped?: 'time_limit'
}> {
  return externalPatterns.map((p) => ({
    pluginId: p.pluginId,
    extractorName: p.extractorName,
    cmd: p.cmd.source,
    extract: p.extract?.source ?? '',
    flags: p.extract?.flags ?? '',
    strategy: p.strategy,
    description: p.description,
    ...(p.stopped ? { stopped: p.stopped } : {})
  }))
}

function validHost(host: string | null | undefined): host is string {
  return !!host && !NON_HOST.test(host)
}

function extractUserTarget(text: string): { host: string; pluginId: string; extractorName: string } | null {
  if (userExtractors.length === 0) return null
  // Every user row's `cmd` in one trip to the worker, then the `extract` of
  // the rows that matched, each on its own as they are reached in order.
  // The text is a shell command, or a page address the site chose.
  const cmdMatched = new Set<ExternalExtractor>()
  for (const [p, found] of runBoundedRules(
    userExtractors,
    (p) => ({ source: p.cmd.source, flags: p.cmd.flags, group: 0, once: true }),
    text, warnStopped
  )) if (found.length > 0) cmdMatched.add(p)
  for (const p of userExtractors) {
    if (p.stopped || !cmdMatched.has(p)) continue
    if (p.strategy) {
      const host = STRATEGIES[p.strategy]?.(text, p.param) ?? null
      if (validHost(host)) return { host, pluginId: p.pluginId, extractorName: p.extractorName }
    } else if (p.extract) {
      const extract = p.extract
      const [, found] = runBoundedRules(
        [p], () => ({ source: extract.source, flags: extract.flags, group: 1, once: true }),
        text, warnStopped
      )[0] ?? [p, []]
      const host = found[0]?.value
      if (validHost(host)) return { host, pluginId: p.pluginId, extractorName: p.extractorName }
    }
  }
  return null
}

/** Extract a single target, with attribution for user-plugin matches. */
export function extractTargetWithProvenance(command: string): {
  host: string | null
  pluginId?: string
  extractorName?: string
} {
  const trimmed = command.trim()
  const wholeLine = extractUserTarget(trimmed)
  if (wholeLine) return wholeLine

  // The browser connector supplies a page address directly, with URL punctuation
  // that can also act as shell syntax in a command.
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    const host = trimmed.match(URL_RE)?.[1]
    return { host: validHost(host) ? host : null }
  }

  for (const segment of simpleCommands(trimmed)) {
    const user = segment === trimmed ? null : extractUserTarget(segment)
    if (user) return user
    const host = extractBundledTarget(segment)
    if (validHost(host)) return { host }
  }
  return { host: null }
}

function extractBundledTarget(segment: string): string | null {
  // The first matching bundled row owns this segment, even with no host.
  for (const p of externalPatterns) {
    if (p.source !== 'bundled') continue
    p.cmd.lastIndex = 0
    if (!p.cmd.test(segment)) continue
    if (p.strategy) return STRATEGIES[p.strategy]?.(segment, p.param) ?? null
    if (p.extract) {
      const match = segment.match(p.extract)
      return match ? (match[1] ?? match[0]) : null
    }
  }
  return urlInArguments(segment)
}
