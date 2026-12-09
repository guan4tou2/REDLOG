import { runBoundedRules } from './bounded-regex'
import { isIPv6 } from './scope-evaluator'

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

interface ShellToken {
  text: string
  start: number
  end: number
  kind: 'word' | 'redirect' | 'separator' | 'invalid'
}

const MAX_SEGMENTS = 32
const RESERVED = /^(?:if|then|elif|else|do|while|until|!|\{|\()$/
const ASSIGNMENT = /^[a-zA-Z_][a-zA-Z_0-9]*=/

// Shell wrappers have only the options whose effect on the command position is
// known here. Unknown options (including forms that supply a new command string)
// leave the segment ambiguous.
interface PrefixOptions {
  switches?: string[]
  values?: string[]
}
const PREFIXES: Partial<Record<string, PrefixOptions>> = {
  sudo: {
    switches: ['-A', '-b', '-E', '-H', '-i', '-k', '-n', '-P', '-s', '-S', '--askpass', '--background', '--login', '--preserve-env', '--shell', '--set-home', '--non-interactive', '--stdin'],
    values: ['-C', '-D', '-g', '-h', '-p', '-R', '-r', '-T', '-t', '-U', '-u', '--close-from', '--chdir', '--group', '--host', '--prompt', '--chroot', '--role', '--command-timeout', '--type', '--other-user', '--user']
  },
  doas: { switches: ['-n'], values: ['-u'] },
  env: { switches: ['-', '-i', '-v', '--ignore-environment', '--debug'], values: ['-u', '-C', '--unset', '--chdir'] },
  time: { switches: ['-p', '-a', '-v', '-q', '--portability', '--append', '--verbose', '--quiet'], values: ['-f', '-o', '--format', '--output'] },
  nohup: {},
  exec: { switches: ['-c', '-l'], values: ['-a'] },
  command: { switches: ['-p'] },
  nice: { values: ['-n', '--adjustment'] },
  stdbuf: { values: ['-i', '-o', '-e', '--input', '--output', '--error'] },
  timeout: { switches: ['--foreground', '--preserve-status', '-v', '--verbose'], values: ['-k', '-s', '--kill-after', '--signal'] }
}

function* shellTokens(line: string): Generator<ShellToken> {
  const redirect = /(?:\d*(?:<<<|<<-?|>>|<>|>\||[<>]&?|[<>])|&>>?)/y
  const separator = /(?:&&|\|[|&]|[;|&\n])/y
  const plain = /[^\s;|&<>'"\x60\\$()]+/y
  let i = 0
  let groups = 0
  while (i < line.length) {
    const char = line[i]
    if (char !== '\n' && /\s/.test(char)) {
      i++
      continue
    }
    if (char === '#') {
      const newline = line.indexOf('\n', i)
      i = newline === -1 ? line.length : newline
      continue
    }
    const start = i
    redirect.lastIndex = separator.lastIndex = i
    const redirection = redirect.exec(line)?.[0]
    const operator = redirection ?? separator.exec(line)?.[0]
    if (operator) {
      const kind = redirection ? 'redirect' : 'separator'
      i += operator.length
      yield { kind, text: operator, start, end: i }
      continue
    }
    if (char === '(' || (char === ')' && groups > 0)) {
      groups += char === '(' ? 1 : -1
      yield { kind: char === '(' ? 'word' : 'separator', text: char, start, end: ++i }
      continue
    }

    // Substitutions have their own quote context. Keep them opaque even when
    // they contain delimiters or nested substitutions.
    const contexts = [{ quote: '', parens: 0 }]
    while (i < line.length) {
      const current = contexts[contexts.length - 1]
      const c = line[i]
      if (c === '\\' && current.quote !== "'") {
        i = Math.min(i + 2, line.length)
        continue
      }
      if (current.quote === '\x60') {
        if (c === current.quote) contexts.pop()
      } else if (current.quote === "'") {
        if (c === current.quote) current.quote = ''
      } else if (c === '$' && line[i + 1] === '(') {
        contexts.push({ quote: '', parens: 1 })
        i += 2
        continue
      } else if (current.quote === '"') {
        if (c === '"') current.quote = ''
        else if (c === '\x60') contexts.push({ quote: c, parens: 0 })
      } else if (c === "'" || c === '"') {
        current.quote = c
      } else if (c === '\x60') {
        contexts.push({ quote: c, parens: 0 })
      } else if (current.parens > 0) {
        if (c === '(') current.parens++
        if (c === ')' && --current.parens === 0) contexts.pop()
      } else {
        if (/[\s;|&<>]/.test(c) || (c === ')' && groups > 0)) break
        plain.lastIndex = i
        if (plain.test(line)) {
          i = plain.lastIndex
          continue
        }
      }
      i++
    }
    const kind = contexts.length === 1 && contexts[0].quote === '' ? 'word' : 'invalid'
    yield { kind, text: line.slice(start, i), start, end: i }
  }
}

function firstOperand(words: ShellToken[], i: number, options: PrefixOptions): number | null {
  while (words[i]?.text.startsWith('-')) {
    const option = words[i++].text
    if (option === '--') break
    if (options.switches?.includes(option)) continue
    const equals = option.indexOf('=')
    const name = equals === -1 ? option : option.slice(0, equals)
    if (options.values?.includes(name)) {
      if (equals === -1) i++
      continue
    }
    if (option.startsWith('--') || option.length < 2) return null
    // Short options can be grouped, and a value option can take an attached value.
    for (let j = 1; j < option.length; j++) {
      const flag = `-${option[j]}`
      if (options.switches?.includes(flag)) continue
      if (!options.values?.includes(flag)) return null
      if (j === option.length - 1) i++
      break
    }
  }
  return i
}

function commandStart(words: ShellToken[], from = 0): number | null {
  let i = from
  while (i < words.length) {
    const word = words[i++].text
    if (RESERVED.test(word) || ASSIGNMENT.test(word)) continue
    const prefix = Object.hasOwn(PREFIXES, word) ? PREFIXES[word] : undefined
    if (!prefix) return i - 1
    const next = firstOperand(words, i, prefix)
    if (next === null) return null
    i = next
    if (word === 'timeout' && !/^\d+(?:\.\d+)?[smhd]?$/.test(words[i++]?.text ?? '')) return null
  }
  return null
}

/** Each simple command of a shell line, from its program on, as
 *  `firstSimpleCommand` reads the first. Stops at the first token it cannot
 *  read, and after `MAX_SEGMENTS`. */
export function* simpleCommands(line: string): Generator<string> {
  let words: ShellToken[] = []
  let redirectPending = false
  let segments = 0
  function command(): string | null {
    const start = commandStart(words)
    if (redirectPending || start === null) return null
    let text = words[start].text
    for (let i = start + 1; i < words.length; i++) {
      const gap = line.slice(words[i - 1].end, words[i].start)
      text += (/^\s*$/.test(gap) ? gap : ' ') + words[i].text
    }
    return text
  }
  for (const token of shellTokens(line)) {
    if (token.kind === 'invalid') return
    if (token.kind === 'separator') {
      const text = command()
      if (text) yield text
      if (++segments === MAX_SEGMENTS) return
      words = []
      redirectPending = false
    } else if (token.kind === 'redirect') {
      // A here-document body may contain arbitrary command-shaped text: the
      // command it feeds is read (`ssh user@host <<EOF`), nothing after it.
      if (/^\d*<<-?$/.test(token.text)) {
        const text = command()
        if (text) yield text
        return
      }
      redirectPending = true
    } else if (redirectPending) {
      redirectPending = false
    } else {
      words.push(token)
    }
  }
  const text = command()
  if (text) yield text
}

/** The first simple command of a shell line, from its program on: past
 *  assignments, reserved words and the wrappers `PREFIXES` knows. `null`
 *  when the line cannot be read. */
export function firstSimpleCommand(line: string): string | null {
  for (const command of simpleCommands(line)) return command
  return null
}

/** Literal words of a standalone command. Reject words that need expansion
 * or unescaping, and keep the quote state for a leading tilde. */
export function literalCommandWords(line: string): Array<{ value: string; quoted: boolean }> | null {
  const words: Array<{ value: string; quoted: boolean }> = []
  for (const token of shellTokens(line)) {
    if (token.kind !== 'word') return null
    const raw = token.text
    if (/^'[^']*'$/.test(raw) || /^"[^"$`\\]*"$/.test(raw)) {
      words.push({ value: raw.slice(1, -1), quoted: true })
    } else if (/^[\p{L}\p{M}\p{N}_./:+~=-]+$/u.test(raw)) {
      words.push({ value: raw, quoted: false })
    } else return null
  }
  return words
}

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
