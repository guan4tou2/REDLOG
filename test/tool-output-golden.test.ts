// Golden tool sessions: Nmap (normal and XML), ffuf (JSON) and nuclei (JSONL),
// each as an operator runs it: the command line and its terminal output arrive
// through the in-process ingest door, the tool writes its output file, and the
// export reads the stored row through the delivery mask. Each step's result is
// pinned:
//
//   - the target ingest stamps on the command row (the bundled tool pack);
//   - the output files the command line names (scan-output-flags.ts);
//   - the preview rows of the saved file (scan-preview.ts);
//   - the command and output an export delivers (delivery/redact.ts).
//
// RedLog has no parser for Nmap's normal output (-oN): it is kept and
// delivered as terminal text, and the preview recognises no format in it.
// That is pinned too, so a parser added later changes this file on purpose.
//
// Every fixture in test/fixtures/tool-golden is synthetic: RFC 5737 addresses,
// `.test` names, in the shape Nmap 7.95, ffuf 2.1 and nuclei 3 write. The two
// credentials (a bearer token in ffuf's -H, a session cookie in nuclei's
// request) are `{{…}}` placeholders, filled at run time from fragments.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initDB, closeDB, bindDBEngagement, getDB } from '../src/core/db/index'
import * as ops from '../src/core/db/operators'
import { ingest } from '../src/core/ingest'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { namedScanOutputs } from '../src/core/scan-output-flags'
import { detectScanFormat, parseScanOutput } from '../src/core/scan-preview'
import { deliveryRedactionPolicy, redactForDelivery } from '../src/core/delivery/redact'
import { loadBuiltinTargetExtractors, unloadBuiltinTargetExtractors } from './helpers/builtin-extractors'

const ENG = 'eng-tools'
const CWD = '/home/op/engagement'
const BEARER = ['sv-ffuf-bear', 'er-0123456789abcdef'].join('')
const COOKIE = ['sv-nuclei-', 'sess-0123456789'].join('')
const fill = (text: string): string => text.replaceAll('{{BEARER}}', BEARER).replaceAll('{{COOKIE}}', COOKIE)
const fixture = (name: string): string => fill(fs.readFileSync(path.join(__dirname, 'fixtures', 'tool-golden', name), 'utf8'))
const AUTH = ['Author', 'ization'].join('')

interface Session {
  name: string
  command: string
  stdout: string
  /** The file the tool wrote, as it is attached. */
  file: string | null
}

const SESSIONS: Session[] = [
  { name: 'nmap', command: 'nmap -sV -sC -oA scans/dmz 198.51.100.20 198.51.100.21', stdout: fixture('nmap-normal.txt'), file: 'nmap.xml' },
  {
    name: 'ffuf',
    command: `ffuf -u https://portal.example.test/FUZZ -w /usr/share/wordlists/dirb/common.txt -H '${AUTH}: Bearer ${BEARER}' -mc 200,204,301,302,307,401,403 -of json -o scans/ffuf-portal.json`,
    stdout: [
      '.git/HEAD               [Status: 200, Size: 23, Words: 2, Lines: 2, Duration: 12ms]',
      'admin                   [Status: 302, Size: 0, Words: 1, Lines: 1, Duration: 12ms]',
      'api                     [Status: 401, Size: 61, Words: 4, Lines: 1, Duration: 12ms]',
      'server-status           [Status: 403, Size: 277, Words: 20, Lines: 10, Duration: 12ms]',
      'robots.txt              [Status: 200, Size: 68, Words: 6, Lines: 4, Duration: 12ms]',
      ':: Progress: [4614/4614] :: Job [1/1] :: 380 req/sec :: Duration: [0:00:12] :: Errors: 0 ::'
    ].join('\n'),
    file: 'ffuf.json'
  },
  { name: 'nuclei', command: 'nuclei -u https://portal.example.test -jsonl -o scans/nuclei-portal.jsonl', stdout: fixture('nuclei.jsonl'), file: 'nuclei.jsonl' }
]

let dir = ''
const stored: Record<string, { targetId: string | null; data: Record<string, unknown> }> = {}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tool-golden-'))
  initDB(dir); bindDBEngagement(ENG)
  ops.ensurePrimaryOperator('op-tools', 'op-tools', ops.generateToken())
  loadBuiltinTargetExtractors()
  for (const s of SESSIONS) {
    const r = ingest({ agentType: 'shell', engagementId: ENG, operatorId: 'op-tools',
      data: { subtype: 'command_end', command: s.command, cwd: CWD, exit_code: 0, command_id: `cmd-${s.name}`, stdout: s.stdout } })
    expect(r.event, s.name).not.toBeNull()
    const row = getDB().prepare('SELECT target_id, data FROM events WHERE id = ?').get(r.event!.id) as { target_id: string | null; data: string }
    stored[s.name] = { targetId: row.target_id, data: JSON.parse(row.data) as Record<string, unknown> }
  }
})
afterAll(() => {
  unloadBuiltinTargetExtractors()
  closeHttpBodyIndex()
  closeDB()
  fs.rmSync(dir, { recursive: true, force: true })
})

const delivered = (name: string): Record<string, unknown> =>
  redactForDelivery({ agentType: 'shell', data: stored[name].data }, deliveryRedactionPolicy({ denylist: [], lootValues: [] })).data

function preview(file: string) {
  const text = fixture(file)
  const bytes = Buffer.byteLength(text)
  return parseScanOutput(text, bytes, bytes)
}

describe('golden tool sessions through ingest, the preview and the delivery mask', () => {
  it('the command row is stored as the terminal sent it, with the target the tool pack reads', () => {
    expect(Object.fromEntries(SESSIONS.map((s) => [s.name, stored[s.name].targetId]))).toEqual({
      nmap: '198.51.100.21', ffuf: 'portal.example.test', nuclei: 'portal.example.test'
    })
    for (const s of SESSIONS) {
      expect(stored[s.name].data.command, s.name).toBe(s.command)
      expect(stored[s.name].data.stdout, s.name).toBe(s.stdout)
    }
  })

  it('the command line names the output file the tool wrote', () => {
    expect(Object.fromEntries(SESSIONS.map((s) => [s.name, namedScanOutputs(s.command, CWD).map((o) => [o.flag, o.path])]))).toEqual({
      nmap: [['-oA', `${CWD}/scans/dmz.xml`]],
      // A gap, pinned as it is today: an unquoted comma (`-mc 200,204,…`, as
      // nearly every ffuf run has) is outside the literal-word class
      // shell-words.ts reads, so the line names no file and the attached JSON
      // is not linked to this command. Without -mc it is named (scan-output-flags.test.ts).
      ffuf: [],
      nuclei: [['-o', `${CWD}/scans/nuclei-portal.jsonl`]]
    })
  })

  it('nmap -oN: no parser; the preview recognises no format, and the text is delivered as recorded', () => {
    const text = fixture('nmap-normal.txt')
    expect(detectScanFormat(text)).toBeNull()
    expect(parseScanOutput(text, text.length, text.length)).toBeNull()
    expect(delivered('nmap').stdout).toBe(text)
  })

  it('nmap -oX: one row per port and host, as the XML records them', () => {
    expect(preview('nmap.xml')).toMatchObject({
      format: 'nmap-xml', total: 6, unreadable: 0, incomplete: false,
      rows: [
        ['files.example.test (198.51.100.20)', '21', 'tcp', 'open', 'ftp', 'vsftpd 3.0.5'],
        ['files.example.test (198.51.100.20)', '22', 'tcp', 'open', 'ssh', 'OpenSSH 9.6p1 Ubuntu 3ubuntu13.5 Ubuntu Linux; protocol 2.0'],
        ['files.example.test (198.51.100.20)', '139', 'tcp', 'open', 'netbios-ssn', 'Samba smbd 4.6.2'],
        ['files.example.test (198.51.100.20)', '445', 'tcp', 'open', 'netbios-ssn', 'Samba smbd 4.6.2'],
        ['files.example.test (198.51.100.20)', '3306', 'tcp', 'filtered', 'mysql', ''],
        ['198.51.100.21', '80', 'tcp', 'open', 'http', 'Apache httpd 2.4.58 (Ubuntu)']
      ]
    })
  })

  it('ffuf -of json: URL, status, length and words; the bearer token in -H leaves masked', () => {
    expect(preview('ffuf.json')).toMatchObject({
      format: 'ffuf-json', total: 5, unreadable: 0, incomplete: false,
      rows: [
        ['https://portal.example.test/.git/HEAD', '200', '23', '2'],
        ['https://portal.example.test/admin', '302', '0', '1'],
        ['https://portal.example.test/api', '401', '61', '4'],
        ['https://portal.example.test/server-status', '403', '277', '20'],
        ['https://portal.example.test/robots.txt', '200', '68', '6']
      ]
    })
    const out = delivered('ffuf')
    expect(out.command).toBe(`ffuf -u https://portal.example.test/FUZZ -w /usr/share/wordlists/dirb/common.txt -H '${AUTH}: [REDACTED:header]' -mc 200,204,301,302,307,401,403 -of json -o scans/ffuf-portal.json`)
    expect(out.stdout).toBe(SESSIONS[1].stdout)
    expect(JSON.stringify(out)).not.toContain(BEARER)
  })

  it('nuclei -jsonl: template, matched-at and severity; the cookie in the recorded request leaves masked', () => {
    expect(preview('nuclei.jsonl')).toMatchObject({
      format: 'nuclei-jsonl', total: 4, unreadable: 0, incomplete: false,
      rows: [
        ['git-config', 'https://portal.example.test/.git/config', 'medium'],
        ['apache-server-status', 'https://portal.example.test/server-status', 'low'],
        ['tech-detect', 'https://portal.example.test/', 'info'],
        ['robots-txt-endpoint', 'https://portal.example.test/robots.txt', 'info']
      ]
    })
    const out = delivered('nuclei')
    expect(out.command).toBe(SESSIONS[2].command)
    const stdout = out.stdout as string
    expect(stdout).not.toContain(COOKIE)
    // The cookie rule reads a JSON-escaped `\r\n` as text, not as a line end
    // (redact.test.ts pins that), so on the line that carries the cookie
    // everything after `Cookie: ` goes: the rest of the request, the response,
    // the address, the time and the curl command. The other lines leave as recorded.
    const [first, ...rest] = SESSIONS[2].stdout.split('\n')
    const cut = first.indexOf('Cookie: ') + 'Cookie: '.length
    expect(stdout).toBe([`${first.slice(0, cut)}[REDACTED:cookie]`, ...rest].join('\n'))
  })
})
