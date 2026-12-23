type HeaderPair = readonly [name: string, value: string]

// Capture marker from hooks/mitmproxy-addon.py.
export const TRUNCATION_HEADER = 'x-redlog-truncated'

export function recordedRequestHeaders(headers: unknown): HeaderPair[] | null {
  const pairs: HeaderPair[] = Array.isArray(headers) ? headers :
    Object.entries(headers ?? {}).flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value]).map(item => [name, item] as const))
  return pairs.some(([name]) => name.toLowerCase() === TRUNCATION_HEADER) ? null : pairs
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** A bash/zsh command that sends the recorded request: its URL, its method,
 *  its headers in the order recorded and its body, each inside single quotes,
 *  where the shell changes nothing. What it cannot promise is the HTTP version
 *  curl negotiates, or header order and case once that is HTTP/2. */
export function curlCommand(method: string, url: string, headers: readonly HeaderPair[], body?: string): string {
  const lines = [`curl ${quote(url)}`]
  // curl reads [] and {} in a URL as ranges and lists of its own.
  if (/[[\]{}]/.test(url)) lines.push('--globoff')
  if (method === 'HEAD') lines.push('--head')
  else if (method !== (body === undefined ? 'GET' : 'POST')) lines.push(`-X ${quote(method)}`)

  for (const [name, value] of headers) {
    if (name.startsWith(':') || name.toLowerCase() === 'content-length') continue
    lines.push(`-H ${quote(value === '' ? `${name};` : `${name}: ${value}`)}`)
  }
  // curl adds these by itself. One the request did not carry is switched off
  // (`Name:` with nothing after it), so the command sends no header of curl's.
  const recorded = new Set(headers.map(([name]) => name.toLowerCase()))
  for (const name of ['User-Agent', 'Accept', ...(body === undefined ? [] : ['Content-Type'])]) {
    if (!recorded.has(name.toLowerCase())) lines.push(`-H ${quote(`${name}:`)}`)
  }
  if (body !== undefined) lines.push(`--data-raw ${quote(body)}`)
  return lines.join(' \\\n  ')
}

/** The request as it goes on the wire in HTTP/1.1: request line, headers in
 *  the order recorded, a blank line, the body. Lines end in CRLF, which
 *  `sqlmap -r`, `ffuf -request` and Burp's Repeater all read.
 *
 *  An HTTP/2 or HTTP/3 capture is written as HTTP/1.1, because the tools that
 *  read this file speak it: its `:authority` becomes `Host`, the other pseudo
 *  headers are dropped. `Content-Length` is written for the body actually
 *  given, not copied, so a file edited by hand stays readable. Returns null
 *  for a URL that has no host or path to put in the request line. */
export function rawHttpRequest(method: string, url: string, headers: readonly HeaderPair[], body?: string, httpVersion?: string): string | null {
  let target: URL
  try { target = new URL(url) } catch { return null }
  if (!target.host) return null
  const version = httpVersion && /^HTTP\/1\.[01]$/.test(httpVersion) ? httpVersion : 'HTTP/1.1'
  const lines = [`${method} ${target.pathname || '/'}${target.search} ${version}`]
  const authority = headers.find(([name]) => name.toLowerCase() === ':authority')?.[1]
  if (!headers.some(([name]) => name.toLowerCase() === 'host')) lines.push(`Host: ${authority || target.host}`)
  for (const [name, value] of headers) {
    const lower = name.toLowerCase()
    // The body below is written whole, so its framing is the length of it.
    if (name.startsWith(':') || lower === 'content-length' || lower === 'transfer-encoding') continue
    // A header value cannot hold a line break; one that does would start a
    // header of its own in the file.
    if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) return null
    lines.push(`${name}: ${value}`)
  }
  if (body !== undefined && body !== '') lines.push(`Content-Length: ${new TextEncoder().encode(body).length}`)
  return `${lines.join('\r\n')}\r\n\r\n${body ?? ''}`
}
