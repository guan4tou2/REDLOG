// #176 with #5: fact previews of Nmap XML, ffuf JSON and nuclei JSON(L) files.
//
// Every fixture in test/fixtures/scan-output is synthetic: RFC 5737 addresses
// and `.test` names, in the shape nmap 7.993, ffuf 2.1.0-dev and nuclei 3.8.0
// wrote when run against 127.0.0.1 on macOS. No real scan data is committed.
// The oversized cases are generated here rather than stored.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { detectScanFormat, parseScanOutput, SCAN_PREVIEW_MAX_READ, type ScanPreview } from '../src/core/scan-preview'
import { scanCell, SCAN_PREVIEW_MAX_CELL, SCAN_PREVIEW_MAX_ROWS } from '../src/core/scan-preview-rows'

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures', 'scan-output', name), 'utf8')
const whole = (text: string): ScanPreview => {
  const bytes = Buffer.byteLength(text)
  const p = parseScanOutput(text, bytes, bytes)
  if (!p) throw new Error('not recognised')
  return p
}

describe('detectScanFormat', () => {
  it('knows each format from its content, not its name', () => {
    expect(detectScanFormat(fixture('nmap-sv.xml'))).toBe('nmap-xml')
    expect(detectScanFormat(fixture('ffuf.json'))).toBe('ffuf-json')
    expect(detectScanFormat(fixture('nuclei.jsonl'))).toBe('nuclei-jsonl')
    expect(detectScanFormat(fixture('nuclei-export.json'))).toBe('nuclei-json')
    expect(detectScanFormat('﻿  ' + fixture('nmap-sv.xml'))).toBe('nmap-xml')
  })

  it('answers null for anything else, so no preview is drawn', () => {
    for (const text of ['', 'plain text', '<html><body>nmaprun</body></html>', '{"results":[]}', '[]', '[1,2]',
      '{"commandline":"x"}', 'Nmap scan report for 192.0.2.1\n22/tcp open ssh', '<?xml version="1.0"?><svg/>']) {
      expect(detectScanFormat(text)).toBeNull()
      expect(parseScanOutput(text, text.length, text.length)).toBeNull()
    }
  })
})

describe('Nmap XML', () => {
  it('lists host, port, protocol, state, service and version as the XML records them', () => {
    const p = whole(fixture('nmap-sv.xml'))
    expect(p).toMatchObject({ format: 'nmap-xml', total: 6, unreadable: 0, incomplete: false })
    expect(p.columns).toEqual(['host', 'port', 'protocol', 'state', 'service', 'version'])
    expect(p.rows).toEqual([
      ['web01.example.test (192.0.2.10)', '22', 'tcp', 'open', 'ssh', 'OpenSSH 9.6p1 Ubuntu 3ubuntu13.5 Ubuntu Linux; protocol 2.0'],
      ['web01.example.test (192.0.2.10)', '80', 'tcp', 'open', 'http', 'nginx 1.24.0 Ubuntu'],
      ['web01.example.test (192.0.2.10)', '443', 'tcp', 'open', 'ssl/http', 'nginx 1.24.0'],
      // A user-given name wins over the PTR name, as in Nmap's own report.
      ['db.example.test (192.0.2.11)', '5432', 'tcp', 'filtered', 'postgresql', ''],
      ['db.example.test (192.0.2.11)', '161', 'udp', 'open|filtered', 'snmp', ''],
      // A host with no port is a row too: its status is what Nmap recorded.
      ['192.0.2.12', '', '', 'down', '', '']
    ])
  })

  it('ignores the hosthint block, so a host is not listed twice', () => {
    const p = whole(fixture('nmap-sv.xml'))
    expect(p.rows.filter((r) => r[0].includes('192.0.2.10'))).toHaveLength(3)
  })

  it('keeps the complete ports of a cut file and says it is incomplete', () => {
    const p = whole(fixture('nmap-truncated.xml'))
    expect(p.incomplete).toBe(true)
    expect(p.rows.map((r) => r[1])).toEqual(['22', '80', '443', '5432'])
  })

  it('reads what it can of a malformed file and counts what it could not', () => {
    const p = whole(fixture('nmap-malformed.xml'))
    expect(p.rows[0]).toEqual(['192.0.2.20', '80', 'tcp', 'open', 'http', ''])
    expect(p.unreadable).toBeGreaterThan(0)
  })

  it('never processes the DTD: no entity is defined, expanded or fetched', () => {
    const p = whole(fixture('nmap-hostile.xml'))
    const all = p.rows.flat().join('\n')
    // `&xxe;` and `&lol9;` stay as the text they are; nothing from /etc/passwd.
    expect(p.rows[0][0]).toBe('&xxe; (192.0.2.30)')
    expect(p.rows[0][4]).toBe('&lol9;')
    expect(all).not.toMatch(/root:|lollol/)
    expect(all).toContain('&remote;')
    // Predefined entities are decoded; markup is text, never HTML.
    expect(p.rows[0][5]).toContain('<script>alert(1)</script>')
    // An escape byte and a bidi override are made visible, not passed through.
    expect(all).not.toMatch(/[\u001b‮\u0000]/)
    // A reference outside Unicode stays literal.
    expect(all).toContain('&#xFFFFFF;')
    expect(p.rows[1][5]).toBe('quote "inside" and \'single\' and &amp;')
  })

  it('is linear on a wide scan: 20 000 ports return 500 rows and count all of them', () => {
    const ports = Array.from({ length: 20000 }, (_, i) =>
      `<port protocol="tcp" portid="${i + 1}"><state state="open"/><service name="s${i}"/></port>`).join('\n')
    const text = `<?xml version="1.0"?><nmaprun><host><status state="up"/><address addr="192.0.2.50" addrtype="ipv4"/><ports>${ports}</ports></host></nmaprun>`
    const started = performance.now()
    const p = whole(text)
    expect(performance.now() - started).toBeLessThan(2000)
    expect(p.total).toBe(20000)
    expect(p.rows).toHaveLength(SCAN_PREVIEW_MAX_ROWS)
  })

  it('says unread bytes are unread when only the first part of a file was read', () => {
    const text = fixture('nmap-sv.xml')
    const p = parseScanOutput(text, Buffer.byteLength(text), SCAN_PREVIEW_MAX_READ * 3)!
    expect(p).toMatchObject({ incomplete: true, total: 6, fileBytes: SCAN_PREVIEW_MAX_READ * 3 })
  })
})

describe('ffuf JSON', () => {
  it('lists URL, status, length and words for each result', () => {
    const p = whole(fixture('ffuf.json'))
    expect(p).toMatchObject({ format: 'ffuf-json', total: 4, unreadable: 0, incomplete: false })
    expect(p.columns).toEqual(['url', 'status', 'length', 'words'])
    expect(p.rows).toEqual([
      ['https://app.example.test/login', '301', '0', '1'],
      ['https://app.example.test/admin', '403', '548', '12'],
      ['https://app.example.test/index.html', '200', '1534', '212'],
      ['https://app.example.test/api', '401', '24', '2']
    ])
  })

  it('an empty run is zero rows, complete', () => {
    expect(whole(fixture('ffuf-empty.json'))).toMatchObject({ total: 0, rows: [], incomplete: false })
  })

  it('keeps the records before a cut', () => {
    const p = whole(fixture('ffuf-truncated.json'))
    expect(p.incomplete).toBe(true)
    expect(p.rows.map((r) => r[0])).toEqual(['https://app.example.test/login', 'https://app.example.test/admin'])
  })

  it('counts a broken record, a number and a string as unreadable and keeps the rest', () => {
    const p = whole(fixture('ffuf-malformed.json'))
    expect(p.rows.map((r) => r[1])).toEqual(['301', '403'])
    expect(p.unreadable).toBe(3)
  })

  it('reads only the top-level results array, and shows hostile values as plain capped text', () => {
    const p = whole(fixture('ffuf-hostile.json'))
    expect(p.total).toBe(3)
    expect(p.rows.flat()).not.toContain('fake')
    expect(p.rows.flat()).not.toContain('decoy')
    const url = p.rows[0][0]
    expect(url).not.toMatch(/[\u001b‮]/)
    expect(url.length).toBe(SCAN_PREVIEW_MAX_CELL)
    expect(url.endsWith('…')).toBe(true)
    // Values of the wrong type are not stringified into something they are not.
    expect(p.rows[1]).toEqual(['', '200', '', ''])
    expect(p.rows[2][0]).toBe('https://app.example.test/]},"results":[')
  })

  it('handles a large run in bounded rows', () => {
    const results = Array.from({ length: 30000 }, (_, i) => JSON.stringify({ url: `https://app.example.test/${i}`, status: 200, length: i, words: 1 }))
    const p = whole(`{"commandline":"ffuf","time":"t","results":[${results.join(',')}],"config":{}}`)
    expect(p).toMatchObject({ total: 30000, incomplete: false })
    expect(p.rows).toHaveLength(SCAN_PREVIEW_MAX_ROWS)
  })
})

describe('nuclei JSONL and JSON', () => {
  const expected = [
    ['tech-detect', 'https://app.example.test/', 'info'],
    ['http-missing-security-headers', 'https://app.example.test/', 'info'],
    ['synthetic-exposed-panel', 'https://app.example.test/admin/', 'medium'],
    ['synthetic-unknown-sev', '192.0.2.40:22', 'unknown']
  ]

  it('lists template, matched-at and the severity the template declared', () => {
    const p = whole(fixture('nuclei.jsonl'))
    expect(p).toMatchObject({ format: 'nuclei-jsonl', total: 4, unreadable: 0, incomplete: false })
    expect(p.columns).toEqual(['template', 'matched_at', 'severity'])
    expect(p.rows).toEqual(expected)
  })

  it('reads the -je array export the same way', () => {
    expect(whole(fixture('nuclei-export.json'))).toMatchObject({ format: 'nuclei-json', rows: expected, incomplete: false })
  })

  it('keeps complete lines of a cut JSONL file, and complete records of a cut array', () => {
    const lines = whole(fixture('nuclei-truncated.jsonl'))
    expect(lines).toMatchObject({ incomplete: true, unreadable: 0 })
    expect(lines.rows).toEqual(expected.slice(0, 2))
    const array = whole(fixture('nuclei-export-truncated.json'))
    expect(array).toMatchObject({ incomplete: true })
    expect(array.rows).toEqual(expected.slice(0, 2))
  })

  it('counts lines that are not records and keeps the records around them', () => {
    const p = whole(fixture('nuclei-malformed.jsonl'))
    expect(p.rows).toEqual([expected[0], expected[2], expected[3]])
    expect(p.unreadable).toBe(3)
    expect(p.incomplete).toBe(false)
  })

  it('shows hostile values as plain capped text and wrong types as blank', () => {
    const p = whole(fixture('nuclei-hostile.jsonl'))
    const all = p.rows.flat().join('\n')
    expect(all).not.toMatch(/[\u0000\u0007\u001b‮]/)
    expect(p.rows[0][1]).toBe('javascript:alert(document.cookie)')
    expect(p.rows[0][2]).toBe('critical��')
    expect(p.rows[1][0]).toHaveLength(SCAN_PREVIEW_MAX_CELL)
    expect(p.rows[1][2]).toBe('')
    expect(p.rows[2]).toEqual(['no-info', '12345', ''])
  })

  it('reads 20 MiB of output only as far as the caller read it', () => {
    const line = JSON.stringify({ 'template-id': 't', info: { severity: 'info' }, 'matched-at': 'https://app.example.test/', response: 'x'.repeat(1000) })
    const count = Math.ceil((20 * 1024 * 1024) / (line.length + 1))
    const file = Array.from({ length: count }, () => line).join('\n') + '\n'
    const read = file.slice(0, SCAN_PREVIEW_MAX_READ)
    const p = parseScanOutput(read, SCAN_PREVIEW_MAX_READ, Buffer.byteLength(file))!
    expect(p.incomplete).toBe(true)
    expect(p.rows).toHaveLength(SCAN_PREVIEW_MAX_ROWS)
    expect(p.total).toBe(Math.floor(SCAN_PREVIEW_MAX_READ / (line.length + 1)))
    expect(p.unreadable).toBe(0)
  })
})

describe('scanCell', () => {
  it('is a string for strings and numbers, blank for anything else', () => {
    expect(scanCell('a\tb\nc')).toBe('a b c')
    expect(scanCell(200)).toBe('200')
    expect(scanCell(null)).toBe('')
    expect(scanCell({ a: 1 })).toBe('')
    expect(scanCell(['x'])).toBe('')
  })
})
