// The hook spool (~/.redlog/pending) is read only as regular files (#176).
//
// A container that bind-mounts the spool writes into it from another security
// domain. Before this, the replay read every `*.json` entry with
// `fs.readFileSync(path)`: a symbolic link was followed to whatever it named,
// and the parse error, quoting the first ten characters, was written to a
// `.why` inside the shared directory; a FIFO blocked the main thread.
//
// Synthetic files only; no hook, no container. Symbolic links and FIFOs are
// POSIX here, so those cases skip on Windows (test/skip-baseline.json).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateLegacySpoolFiles, replaySpoolDirectory } from '../src/core/spool-replay'
import { NotRegularSpoolFile, readRegularSpoolFile } from '../src/core/spool-file'

const ACTIVE = { engagementId: 'eng-nr', operatorId: 'op-nr' }
const HOUR = 3600_000
const posix = process.platform !== 'win32'
// Starts with a-f so that JSON.parse quotes it: `Unexpected token 'd', "deadbeefca"...`.
const SECRET = 'deadbeefcafe0123456789abcdef0123456789abcdef0123456789abcdef0000'

const dirs: string[] = []
const tmp = (label: string): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-nr-${label}-`)); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

const shell = (command: string) => ({
  agent_type: 'shell', data: { subtype: 'command_start', command, terminalId: 't-nr', pid: 7 }, _identity: ACTIVE
})
const put = (dir: string, name: string, body: unknown): string => {
  const file = path.join(dir, name)
  fs.writeFileSync(file, JSON.stringify(body))
  fs.utimesSync(file, (Date.now() - HOUR) / 1000, (Date.now() - HOUR) / 1000)
  return file
}
/** Every file under `dir`, recursively, with its text (links not followed). */
const everything = (dir: string): Array<{ rel: string; text: string | null }> => {
  const out: Array<{ rel: string; text: string | null }> = []
  for (const entry of fs.readdirSync(dir, { recursive: true }) as string[]) {
    const full = path.join(dir, entry)
    const st = fs.lstatSync(full)
    out.push({ rel: entry, text: st.isFile() ? fs.readFileSync(full, 'utf8') : null })
  }
  return out
}

describe('the spool reader opens regular files only', () => {
  it.skipIf(!posix)('does not follow a symbolic link, and nothing it writes holds the target', () => {
    const outside = tmp('outside')
    const secretFile = path.join(outside, 'api-token')
    fs.writeFileSync(secretFile, SECRET, { mode: 0o600 })
    const d = tmp('link')
    fs.symlinkSync(secretFile, path.join(d, '0001.json'))
    put(d, '0002.json', shell('whoami'))

    const emitted: string[] = []
    const r = replaySpoolDirectory(d, ACTIVE, (e) => { emitted.push(String(e.data.command)); return true })

    expect(emitted).toEqual(['whoami'])
    expect(r.outcomes['0001.json']).toBe('quarantined')
    // Moved as a link into `_unknown`: whose it is cannot be read.
    const moved = path.join(d, 'quarantine', '_unknown', 'malformed--0001.json')
    expect(fs.lstatSync(moved).isSymbolicLink()).toBe(true)
    const why = JSON.parse(fs.readFileSync(`${moved}.why`, 'utf8')) as { detail: string }
    expect(why.detail).toMatch(/not a regular file/)
    // The target is untouched, and none of its text is in the spool.
    expect(fs.readFileSync(secretFile, 'utf8')).toBe(SECRET)
    for (const f of everything(d)) expect(f.text ?? '', f.rel).not.toContain(SECRET.slice(0, 8))
  })

  it.skipIf(!posix)('does not block on a FIFO', () => {
    const d = tmp('fifo')
    const fifo = path.join(d, '0001.json')
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0)
    put(d, '0002.json', shell('id'))

    const started = Date.now()
    const r = replaySpoolDirectory(d, ACTIVE, () => true)

    expect(Date.now() - started).toBeLessThan(2000)
    expect(r.outcomes['0001.json']).toBe('quarantined')
    expect(r.outcomes['0002.json']).toBe('ingested')
    expect(fs.lstatSync(path.join(d, 'quarantine', '_unknown', 'malformed--0001.json')).isFIFO()).toBe(true)
  })

  it('sets aside a directory named like a spool file instead of retrying it forever', () => {
    const d = tmp('dir')
    fs.mkdirSync(path.join(d, '0001.json'))
    const r = replaySpoolDirectory(d, ACTIVE, () => true)
    expect(r.outcomes['0001.json']).toBe('quarantined')
    expect(r.failed).toBe(0)
    expect(fs.statSync(path.join(d, 'quarantine', '_unknown', 'malformed--0001.json')).isDirectory()).toBe(true)
  })

  it.skipIf(!posix)('refuses a link swapped in after the caller looked, on the open itself', () => {
    const d = tmp('swap')
    const target = path.join(d, 'target')
    fs.writeFileSync(target, '{}')
    const link = path.join(d, 'link.json')
    fs.symlinkSync(target, link)
    expect(() => readRegularSpoolFile(link)).toThrow(NotRegularSpoolFile)
    expect(readRegularSpoolFile(target)).toBe('{}')
  })

  it.skipIf(!posix)('leaves a legacy `.bad` entry that is a link where it is, unread', () => {
    const outside = tmp('outside-legacy')
    const secretFile = path.join(outside, 'secret')
    fs.writeFileSync(secretFile, SECRET)
    const d = tmp('legacy')
    fs.symlinkSync(secretFile, path.join(d, '0001.json.bad'))
    expect(migrateLegacySpoolFiles(d, ACTIVE).outcomes['0001.json.bad']).toBe('deferred')
    expect(fs.lstatSync(path.join(d, '0001.json.bad')).isSymbolicLink()).toBe(true)
    for (const f of everything(d)) expect(f.text ?? '', f.rel).not.toContain(SECRET.slice(0, 8))
  })
})
