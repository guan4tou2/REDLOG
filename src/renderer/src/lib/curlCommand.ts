type HeaderPair = readonly [name: string, value: string]

// Capture marker from hooks/mitmproxy-addon.py and src/core/scope-sanitize.ts.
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
