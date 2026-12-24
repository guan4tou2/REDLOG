// Nmap XML (`-oX`, the `.xml` of `-oA`) as rows of facts. See scan-preview.ts.
//
// A hand-written scanner, not an XML library: it reads start and end tags and
// their attributes, and nothing else. A `<!DOCTYPE …>` (with or without an
// internal subset) is skipped as a whole. Only the five predefined entities and
// numeric character references are decoded; any other `&name;` stays as the
// text it is. So an entity cannot be defined, expanded or fetched from outside.
// The scan is a single loop with no recursion and no element stack, so nesting
// depth costs nothing.

import { RowSink, scanCell, type ParsedRows } from './scan-preview-rows'

const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decode(value: string): string {
  if (!value.includes('&')) return value
  return value.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,4});/g, (whole, ref: string) => {
    if (ref[0] !== '#') return Object.hasOwn(PREDEFINED, ref) ? PREDEFINED[ref] : whole
    const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
  })
}

const ATTR = /([A-Za-z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

function attributes(body: string): Record<string, string> {
  const out: Record<string, string> = {}
  ATTR.lastIndex = 0
  for (let m = ATTR.exec(body); m; m = ATTR.exec(body)) {
    if (!Object.hasOwn(out, m[1])) out[m[1]] = decode(m[2] ?? m[3] ?? '')
  }
  return out
}

/** The index of the `>` that closes a tag opened at `from`, skipping quoted
 *  attribute values, or -1 when the text ends first. */
function tagEnd(text: string, from: number): number {
  let quote = ''
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (quote) { if (c === quote) quote = '' } else if (c === '"' || c === "'") quote = c
    else if (c === '>') return i
  }
  return -1
}

/** The end of a `<!DOCTYPE …>`, including an internal subset in `[…]`. */
function doctypeEnd(text: string, from: number): number {
  let quote = ''
  let subset = false
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (quote) { if (c === quote) quote = '' } else if (c === '"' || c === "'") quote = c
    else if (c === '[') subset = true
    else if (c === ']') subset = false
    else if (c === '>' && !subset) return i
  }
  return -1
}

interface Port { protocol: string; port: string; state: string; service: string; version: string }
interface Host { addr: string; mac: string; name: string; status: string; ports: number }

function hostLabel(h: Host): string {
  const addr = h.addr || h.mac
  return h.name && addr ? `${h.name} (${addr})` : h.name || addr
}

export function parseNmapXml(text: string): ParsedRows {
  const sink = new RowSink()
  let host: Host | null = null
  let port: Port | null = null
  let closed = false
  let i = 0
  const flushHost = (): void => {
    // A host with no port listed is still a row: its status is a fact.
    if (host && host.ports === 0) sink.push([scanCell(hostLabel(host)), '', '', scanCell(host.status), '', ''])
    host = null
  }
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    if (lt < 0) break
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4)
      if (end < 0) { i = text.length; break }
      i = end + 3; continue
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9)
      if (end < 0) { i = text.length; break }
      i = end + 3; continue
    }
    if (text.startsWith('<!', lt)) {
      const end = doctypeEnd(text, lt + 2)
      if (end < 0) { i = text.length; break }
      i = end + 1; continue
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2)
      if (end < 0) { i = text.length; break }
      i = end + 2; continue
    }
    const end = tagEnd(text, lt + 1)
    if (end < 0) { i = text.length; break }
    const raw = text.slice(lt + 1, end)
    i = end + 1
    const closing = raw.startsWith('/')
    const nameMatch = /^\/?\s*([A-Za-z_][-\w:.]*)/.exec(raw)
    // `<` that opens no tag: text the tool would never write.
    if (!nameMatch) { sink.unreadable++; continue }
    const name = nameMatch[1]
    const selfClosing = raw.endsWith('/')
    if (closing) {
      if (name === 'port' && port && host) {
        const h: Host = host
        sink.push([scanCell(hostLabel(h)), scanCell(port.port), scanCell(port.protocol), scanCell(port.state), scanCell(port.service), scanCell(port.version)])
        h.ports++
        port = null
      } else if (name === 'host') flushHost()
      else if (name === 'nmaprun') closed = true
      continue
    }
    const body = raw.slice(nameMatch[0].length)
    if (name === 'host') {
      flushHost()
      host = { addr: '', mac: '', name: '', status: '', ports: 0 }
      if (selfClosing) flushHost()
    } else if (!host) {
      continue
    } else if (name === 'status' && !port) {
      host.status = attributes(body).state ?? ''
    } else if (name === 'address' && !port) {
      const a = attributes(body)
      if (a.addrtype === 'mac') { if (!host.mac) host.mac = a.addr ?? '' } else if (!host.addr) host.addr = a.addr ?? ''
    } else if (name === 'hostname' && !port) {
      const a = attributes(body)
      if (!host.name || a.type === 'user') host.name = a.name ?? host.name
    } else if (name === 'port') {
      const a = attributes(body)
      port = { protocol: a.protocol ?? '', port: a.portid ?? '', state: '', service: '', version: '' }
      if (selfClosing) {
        sink.push([scanCell(hostLabel(host)), scanCell(port.port), scanCell(port.protocol), '', '', ''])
        host.ports++
        port = null
      }
    } else if (name === 'state' && port) {
      port.state = attributes(body).state ?? ''
    } else if (name === 'service' && port) {
      const a = attributes(body)
      const service = a.name ?? ''
      port.service = a.tunnel && service ? `${a.tunnel}/${service}` : service
      port.version = [a.product, a.version, a.extrainfo].filter((v) => v).join(' ')
    }
  }
  // A host still open when the text ends: its finished ports are already rows.
  if (host && (host as Host).ports === 0 && ((host as Host).addr || (host as Host).mac)) flushHost()
  return sink.result(!closed)
}
