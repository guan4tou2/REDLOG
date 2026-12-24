// #176: which output file a recorded Nmap, ffuf or nuclei command line names,
// and the preview read from an attached file's verified copy. The command
// check only ever narrows the commands an artifact row already lists.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { commandsNamingArtifact, namedScanOutputs } from '../src/core/scan-output-flags'
import { previewSavedScan } from '../src/core/evidence-content'

const cwd = '/work/acme'
const named = (command: string): Array<[string, string]> => namedScanOutputs(command, cwd).map((n) => [n.flag, n.path])

describe('namedScanOutputs', () => {
  it('reads Nmap -oX and -oA, separate or attached', () => {
    expect(named('nmap -sV -oX scan.xml 192.0.2.1')).toEqual([['-oX', '/work/acme/scan.xml']])
    expect(named('sudo nmap -sS -oA scans/web 192.0.2.1')).toEqual([['-oA', '/work/acme/scans/web.xml']])
    expect(named('nmap -oX/tmp/a.xml 192.0.2.1')).toEqual([['-oX', '/tmp/a.xml']])
    expect(named('nmap -oX - 192.0.2.1')).toEqual([])
    expect(named('nmap -oN scan.txt -oG scan.gnmap 192.0.2.1')).toEqual([])
  })

  it('reads ffuf -o when the format is JSON, the default, or all', () => {
    expect(named('ffuf -u https://app.example.test/FUZZ -w w.txt -o out.json')).toEqual([['-o', '/work/acme/out.json']])
    expect(named('ffuf -u https://app.example.test/FUZZ -w w.txt -of json -o=out.json')).toEqual([['-o', '/work/acme/out.json']])
    expect(named('ffuf -u https://app.example.test/FUZZ -w w.txt -of all -o out')).toEqual([['-o', '/work/acme/out.json']])
    expect(named('ffuf -u https://app.example.test/FUZZ -w w.txt -of csv -o out.csv')).toEqual([])
  })

  it('reads nuclei -o only with -jsonl, and the JSON export options', () => {
    expect(named('nuclei -u https://app.example.test -jsonl -o n.jsonl')).toEqual([['-o', '/work/acme/n.jsonl']])
    expect(named('nuclei -u https://app.example.test -o n.txt')).toEqual([])
    expect(named('nuclei -l hosts.txt -je n.json -jle n2.jsonl')).toEqual([['-je', '/work/acme/n.json'], ['-jle', '/work/acme/n2.jsonl']])
  })

  it('claims nothing for words the shell would expand, or for other programs', () => {
    expect(named('nmap -oX $OUT 192.0.2.1')).toEqual([])
    expect(named('nmap -oX "$(date).xml" 192.0.2.1')).toEqual([])
    expect(named('nmap -oX ~/scan.xml 192.0.2.1')).toEqual([])
    expect(named('echo nmap -oX scan.xml')).toEqual([])
    expect(named('cat scan.xml | grep open')).toEqual([])
    expect(namedScanOutputs('nmap -oX a.xml 192.0.2.1', 'relative/cwd')).toEqual([])
  })

  it('reads each command of a compound line, unless the line changes directory', () => {
    expect(named('nmap -oX a.xml 192.0.2.1; ffuf -w w -u https://app.example.test/FUZZ -o b.json')).toEqual([
      ['-oX', '/work/acme/a.xml'], ['-o', '/work/acme/b.json']
    ])
    expect(named('cd /x && nmap -oX a.xml 192.0.2.1')).toEqual([])
  })
})

describe('saved scan preview and the commands naming the file', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-scan-')); initDB(dir) })
  afterEach(() => { closeHttpBodyIndex(); closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

  const insert = (id: string, agentType: string, subtype: string, data: Record<string, unknown>): void => {
    getDB().prepare(`INSERT INTO events (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at,hash)
      VALUES (?,1,'project','capture','operator',?,?,'host',?,1,'hash')`).run(id, agentType, subtype, JSON.stringify({ subtype, ...data }))
  }
  const attach = (id: string, bytes: Buffer, original: string, related: string[] = []): void => {
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const stored = `artifacts/${sha256.slice(0, 12)}-file`
    fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true })
    fs.writeFileSync(path.join(dir, stored), bytes)
    insert(id, 'file_transfer', 'artifact_added', {
      source: 'terminal', path: original, stored, sha256, size: bytes.length, mtime: 1,
      ...(related.length ? { related_commands: related.map((event_id) => ({ event_id, method: 'cwd-and-time-overlap' })) } : {})
    })
  }
  const nmap = fs.readFileSync(path.join(__dirname, 'fixtures', 'scan-output', 'nmap-sv.xml'))

  it('previews the verified copy and leaves the stored file and row unchanged', () => {
    attach('a1', nmap, '/work/acme/scans/web.xml')
    const before = getDB().prepare('SELECT data, hash FROM events WHERE id = ?').get('a1')
    const r = previewSavedScan('project', 'a1')
    expect(r.ok && r.value).toMatchObject({ format: 'nmap-xml', total: 6, incomplete: false, readBytes: nmap.length, fileBytes: nmap.length })
    expect(getDB().prepare('SELECT data, hash FROM events WHERE id = ?').get('a1')).toEqual(before)
    expect(fs.readdirSync(path.join(dir, 'artifacts'))).toHaveLength(1)
  })

  it('answers null for a file no supported tool wrote, and refuses a copy that changed', () => {
    attach('a2', Buffer.from('just notes\n'), '/work/acme/notes.txt')
    expect(previewSavedScan('project', 'a2')).toEqual({ ok: true, value: null })
    attach('a3', nmap, '/work/acme/x.xml')
    const row = getDB().prepare('SELECT data FROM events WHERE id = ?').get('a3') as { data: string }
    fs.writeFileSync(path.join(dir, JSON.parse(row.data).stored), Buffer.concat([nmap.subarray(0, nmap.length - 1), Buffer.from('X')]))
    expect(previewSavedScan('project', 'a3')).toMatchObject({ ok: false, status: 'changed' })
  })

  it('has no preview for a row that is not an attached file', () => {
    insert('c0', 'shell', 'command_end', { command: 'id', cwd: '/' })
    expect(previewSavedScan('project', 'c0')).toMatchObject({ ok: false, status: 'unsupported' })
  })

  it('names only listed commands whose command line names this exact path', () => {
    insert('c1', 'shell', 'command_end', { command: 'nmap -sV -oA scans/web 192.0.2.10', cwd: '/work/acme' })
    insert('c2', 'shell', 'command_end', { command: 'ls -la', cwd: '/work/acme' })
    insert('c3', 'shell', 'command_end', { command: 'nmap -oX other.xml 192.0.2.10', cwd: '/work/acme' })
    insert('c4', 'shell', 'command_end', { command: 'nmap -oX scans/web.xml 192.0.2.10', cwd: '/work/acme' })
    attach('a4', nmap, '/work/acme/scans/web.xml', ['c1', 'c2', 'c3', 'missing'])
    expect(commandsNamingArtifact('a4')).toEqual([{ eventId: 'c1', flag: '-oA', command: 'nmap -sV -oA scans/web 192.0.2.10' }])
    // c4 names the file but is not in the row's list, so it is not offered.
    expect(commandsNamingArtifact('c1')).toEqual([])
  })
})
