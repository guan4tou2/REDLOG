// ffuf JSON (`-of json -o`) and nuclei JSONL (`-jsonl -o`, `-jle`) and JSON
// (`-je`) as rows of facts. See scan-preview.ts.
//
// A cut or still-growing file is the normal case for a scan someone attached
// mid-run, so the whole document is never handed to JSON.parse. Records are
// found one at a time by a bracket scanner that respects strings, and each
// complete record is parsed on its own. A record that does not parse is
// counted as unreadable; a record the text ends inside makes the preview
// incomplete. Neither stops the rows before it from being shown.

import { RowSink, scanCell, SCAN_PREVIEW_MAX_RECORD, type ParsedRows } from './scan-preview-rows'

const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\r' || c === '\t'

/** The index of the bracket that closes the one at `start`, or -1. */
function matchEnd(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++
      if (i >= text.length) return -1
    } else if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') { if (--depth === 0) return i }
  }
  return -1
}

/** Reads the array whose `[` is at `open`, one element at a time. Returns the
 *  index of its `]`, or -1 when the text ends first. */
function eachElement(text: string, open: number, sink: RowSink, use: (value: unknown) => void): number {
  let p = open + 1
  for (;;) {
    while (p < text.length && (isSpace(text[p]) || text[p] === ',')) p++
    if (p >= text.length) return -1
    const c = text[p]
    if (c === ']') return p
    if (c === '{' || c === '[') {
      const end = matchEnd(text, p)
      if (end < 0) return -1
      if (end + 1 - p > SCAN_PREVIEW_MAX_RECORD) sink.unreadable++
      else {
        let value: unknown
        try { value = JSON.parse(text.slice(p, end + 1)) } catch { sink.unreadable++; p = end + 1; continue }
        use(value)
      }
      p = end + 1
      continue
    }
    // A scalar where a record belongs: not a record, skipped to the next comma.
    let q = p
    while (q < text.length && text[q] !== ',' && text[q] !== ']') {
      if (text[q] === '"') { for (q++; q < text.length && text[q] !== '"'; q++) if (text[q] === '\\') q++ }
      q++
    }
    if (q >= text.length) return -1
    sink.unreadable++
    p = q
  }
}

/** Where the value of the top-level `key` starts in the object at `open`. */
function topLevelValue(text: string, open: number, key: string): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      const from = i
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++
      if (i >= text.length) return -1
      if (depth !== 1) continue
      let j = i + 1
      while (j < text.length && isSpace(text[j])) j++
      if (text[j] !== ':') continue
      let name: unknown
      try { name = JSON.parse(text.slice(from, i + 1)) } catch { continue }
      if (name !== key) continue
      j++
      while (j < text.length && isSpace(text[j])) j++
      return j < text.length ? j : -1
    } else if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') { if (--depth === 0) return -1 }
  }
  return -1
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null

function ffufRow(sink: RowSink, value: unknown): void {
  const r = record(value)
  if (!r) { sink.unreadable++; return }
  sink.push([scanCell(r.url), scanCell(r.status), scanCell(r.length), scanCell(r.words)])
}

export function parseFfufJson(text: string): ParsedRows {
  const sink = new RowSink()
  const open = text.indexOf('{')
  const at = open < 0 ? -1 : topLevelValue(text, open, 'results')
  if (at < 0 || text[at] !== '[') {
    // `"results": null` is how ffuf writes a run with no results.
    const complete = open >= 0 && matchEnd(text, open) >= 0
    return sink.result(!complete)
  }
  const close = eachElement(text, at, sink, (v) => ffufRow(sink, v))
  return sink.result(close < 0 || matchEnd(text, open) < 0)
}

function nucleiRow(sink: RowSink, value: unknown): void {
  const r = record(value)
  if (!r) { sink.unreadable++; return }
  const info = record(r.info)
  sink.push([scanCell(r['template-id']), scanCell(r['matched-at']), scanCell(info?.severity)])
}

/** nuclei `-je`: one JSON array of results. */
export function parseNucleiJson(text: string): ParsedRows {
  const sink = new RowSink()
  const open = text.indexOf('[')
  const close = open < 0 ? -1 : eachElement(text, open, sink, (v) => nucleiRow(sink, v))
  return sink.result(close < 0)
}

/** nuclei `-jsonl -o` or `-jle`: one result per line. */
export function parseNucleiJsonl(text: string): ParsedRows {
  const sink = new RowSink()
  let incomplete = false
  let start = 0
  while (start < text.length) {
    let nl = text.indexOf('\n', start)
    const last = nl < 0
    if (last) nl = text.length
    const line = text.slice(start, nl).trim()
    start = nl + 1
    if (!line) continue
    if (line.length > SCAN_PREVIEW_MAX_RECORD) { sink.unreadable++; continue }
    let value: unknown
    try { value = JSON.parse(line) } catch {
      // A last line that does not parse is a record the file ends inside.
      if (last) incomplete = true
      else sink.unreadable++
      continue
    }
    nucleiRow(sink, value)
  }
  return sink.result(incomplete)
}
