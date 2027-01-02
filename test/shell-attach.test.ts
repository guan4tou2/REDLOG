import { describe, it, expect } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

// `redlog attach <file>...` (D36, ruling 91): the operator names a file in a
// terminal and RedLog copies it into the open project as evidence. Typing the
// command is the pick, so nothing asks first. The adapter makes the path
// absolute, refuses what is not a non-empty regular file before asking the
// app, POSTs `/api/artifact` with the bearer token, and says what became of
// each file.

const curl = spawnSync('curl', ['--version'], { stdio: 'ignore' }).status === 0

interface Seen { method: string | undefined; url: string | undefined; auth: string; body: Record<string, unknown> | null }
type Mode =
  | { kind: 'created'; duplicate?: boolean }
  | { kind: 'status'; code: number; body: string }

function serve(mode: Mode): Promise<{ port: number; close: () => void; seen: Seen[] }> {
  const seen: Seen[] = []
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        let body: Record<string, unknown> | null = null
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> } catch { /* recorded as null */ }
        seen.push({ method: req.method, url: req.url, auth: req.headers.authorization ?? '', body })
        res.setHeader('Content-Type', 'application/json')
        if (mode.kind === 'created') {
          res.statusCode = 201
          res.end(JSON.stringify({
            stored: 'artifacts/0123456789ab-scan.nmap', sha256: 'ab12cd34ef56'.repeat(5) + 'abcd',
            size: 12, duplicate: mode.duplicate === true, event_id: 'e1'
          }))
          return
        }
        res.statusCode = mode.code
        res.end(mode.body)
      })
    })
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: (server.address() as { port: number }).port, close: () => server.close(), seen })
    })
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = http.createServer()
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)) })
  })
}

const posix = (p: string): string => p.split(path.sep).join('/')

for (const shell of ['bash', 'zsh'] as const) {
  const available = curl && spawnSync(shell, ['-c', 'exit 0'], { stdio: 'ignore' }).status === 0
  const hook = path.resolve(`hooks/shell-${shell}-hook.${shell === 'zsh' ? 'zsh' : 'sh'}`)

  /** Run `body` in a fresh shell that sourced the hook, in a work directory holding `files`. */
  const attach = (
    port: number | null,
    files: Record<string, string>,
    body: string
  ): Promise<{ out: string; err: string; rc: number; work: string }> => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-attach-'))
    const dir = path.join(home, '.redlog')
    const work = path.join(home, 'work')
    fs.mkdirSync(dir)
    fs.mkdirSync(work)
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(work, name), content)
    fs.writeFileSync(path.join(dir, 'active-identity.json'), JSON.stringify({ engagementId: 'attach-project', operatorId: 'attach-operator' }))
    if (port !== null) {
      fs.writeFileSync(path.join(dir, 'api-port'), String(port))
      fs.writeFileSync(path.join(dir, 'api-token'), 'tok')
    }
    const args = shell === 'zsh' ? ['-dfc'] : ['--noprofile', '--norc', '-c']
    return new Promise((resolve, reject) => {
      execFile(shell, [...args, `source "$1"; cd "$2"; ${body}; echo "rc=$?"`, 'redlog-attach', hook, posix(work)], {
        encoding: 'utf8', timeout: 30_000,
        env: { PATH: process.env.PATH ?? '', HOME: posix(home), _REDLOG_DIR: posix(dir), REDLOG_HOOK_NONINTERACTIVE: '1' }
      }, (error, stdout, stderr) => {
        fs.rmSync(home, { recursive: true, force: true })
        if (error && (error as { killed?: boolean }).killed) { reject(error); return }
        const rc = Number(/rc=(\d+)\s*$/.exec(stdout)?.[1] ?? NaN)
        resolve({ out: stdout.replace(/rc=\d+\s*$/, ''), err: stderr, rc, work })
      })
    })
  }

  ;(available ? describe : describe.skip)(`${shell} redlog attach`, () => {
    it('attaches a file given relatively: absolute path, terminal id and token sent, one line said, exit 0', async () => {
      const app = await serve({ kind: 'created' })
      try {
        const r = await attach(app.port, { 'scan.nmap': 'twelve bytes' }, 'redlog attach scan.nmap')
        expect(r.out).toMatch(/\[redlog\] attached scan\.nmap .* sha256 [0-9a-f]{12} .* 12 bytes/)
        expect(r.out).not.toContain('already in the project')
        expect(r.rc, r.out + r.err).toBe(0)
        expect(app.seen).toHaveLength(1)
        const [req] = app.seen
        expect(req.method).toBe('POST')
        expect(req.url).toBe('/api/artifact')
        expect(req.auth).toBe('Bearer tok')
        const sent = String(req.body?.path)
        expect(sent.endsWith('scan.nmap')).toBe(true)
        expect(path.isAbsolute(sent) || /^[A-Za-z]:[\\/]/.test(sent)).toBe(true)
        expect(typeof req.body?.terminal_id).toBe('string')
        expect(String(req.body?.terminal_id).length).toBeGreaterThan(0)
        expect(Object.keys(req.body ?? {}).sort()).toEqual(['path', 'terminal_id'])
      } finally { app.close() }
    })

    it('says so when RedLog already had the same bytes', async () => {
      const app = await serve({ kind: 'created', duplicate: true })
      try {
        const r = await attach(app.port, { 'scan.nmap': 'twelve bytes' }, 'redlog attach scan.nmap')
        expect(r.out).toContain('attached scan.nmap')
        expect(r.out).toContain('(already in the project)')
        expect(r.rc, r.out + r.err).toBe(0)
      } finally { app.close() }
    })

    it('two files, the first missing: one "not a file" line, the second is attached, exit 1, one request', async () => {
      const app = await serve({ kind: 'created' })
      try {
        const r = await attach(app.port, { 'scan.nmap': 'twelve bytes' }, 'redlog attach nope.txt scan.nmap')
        expect(r.err).toContain('[redlog] attach: not a file: nope.txt')
        expect(r.err.match(/not a file/g)).toHaveLength(1)
        expect(r.out).toContain('attached scan.nmap')
        expect(r.rc, r.out + r.err).toBe(1)
        expect(app.seen).toHaveLength(1)
      } finally { app.close() }
    })

    it('a directory is not a file, and nothing is asked of RedLog', async () => {
      const app = await serve({ kind: 'created' })
      try {
        const r = await attach(app.port, {}, 'mkdir sub; redlog attach sub')
        expect(r.err).toContain('[redlog] attach: not a file: sub')
        expect(r.rc, r.out + r.err).toBe(1)
        expect(app.seen).toEqual([])
      } finally { app.close() }
    })

    it('an empty file is refused before RedLog is asked', async () => {
      const app = await serve({ kind: 'created' })
      try {
        const r = await attach(app.port, { 'empty.txt': '' }, 'redlog attach empty.txt')
        expect(r.err).toContain('[redlog] attach: empty file: empty.txt')
        expect(r.rc, r.out + r.err).toBe(1)
        expect(app.seen).toEqual([])
      } finally { app.close() }
    })

    it('a name with a space and a quote reaches RedLog exactly, as valid JSON', async () => {
      const app = await serve({ kind: 'created' })
      try {
        // Windows cannot hold a double quote in a file name.
        const name = process.platform === 'win32' ? 'a b\'c.txt' : 'a b"c.txt'
        const r = await attach(app.port, { [name]: 'twelve bytes' }, `redlog attach $'${name.replace(/'/g, "\\'")}'`)
        expect(r.rc, r.out + r.err).toBe(0)
        expect(app.seen).toHaveLength(1)
        const sent = String(app.seen[0].body?.path)
        expect(sent.endsWith(name)).toBe(true)
        if (process.platform !== 'win32') expect(sent).toBe(`${posix(r.work)}/${name}`)
      } finally { app.close() }
    })

    it('no project open (503): says so, exit 1', async () => {
      const app = await serve({ kind: 'status', code: 503, body: '{"error":"No project open. Open a project in the RedLog UI first."}' })
      try {
        const r = await attach(app.port, { 'a.txt': 'x', 'b.txt': 'y' }, 'redlog attach a.txt b.txt')
        expect(r.err).toContain('no project is open in RedLog; nothing was attached')
        expect(r.rc, r.out + r.err).toBe(1)
        // The rest would fail the same way.
        expect(app.seen).toHaveLength(1)
      } finally { app.close() }
    })

    it('RedLog not reachable: nothing listens on the port the files name', async () => {
      const r = await attach(await freePort(), { 'a.txt': 'x' }, 'redlog attach a.txt')
      expect(r.err).toContain('[redlog] attach: RedLog is not reachable; nothing was attached')
      expect(r.out).not.toContain('attached a.txt')
      expect(r.rc, r.out + r.err).toBe(1)
    })

    // Both limits leave curl with 28; only the time it took to connect tells
    // "never reached" from "took the file and did not answer".
    it('a timeout after connecting says so; one before connecting is not reachable', async () => {
      const timedOut = (connect: string): string => `curl() { cat >/dev/null; printf '\\n${connect} 000'; return 28; }; redlog attach a.txt`
      const answered = await attach(await freePort(), { 'a.txt': 'x' }, timedOut('0.000312'))
      expect(answered.err).toContain('RedLog did not answer within 60 s; check the project before attaching again: a.txt')
      expect(answered.rc, answered.out + answered.err).toBe(1)
      const refused = await attach(await freePort(), { 'a.txt': 'x' }, timedOut('0.000000'))
      expect(refused.err).toContain('RedLog is not reachable; nothing was attached')
      expect(refused.err).not.toContain('did not answer')
    })

    it('RedLog not reachable: no port file at all', async () => {
      const r = await attach(null, { 'a.txt': 'x' }, 'redlog attach a.txt')
      expect(r.err).toContain('RedLog is not reachable; nothing was attached')
      expect(r.rc, r.out + r.err).toBe(1)
    })

    it('no argument: prints the usage, exit 2', async () => {
      const app = await serve({ kind: 'created' })
      try {
        const r = await attach(app.port, {}, 'redlog attach')
        expect(r.err).toContain('usage: redlog attach <file>...')
        expect(r.rc, r.out + r.err).toBe(2)
        expect(app.seen).toEqual([])
      } finally { app.close() }
    })

    it('a refusal from RedLog prints its sentence and the name as typed, exit 1', async () => {
      const app = await serve({ kind: 'status', code: 400, body: '{"error":"not a regular file","code":"not-a-file"}' })
      try {
        const r = await attach(app.port, { 'a.txt': 'x' }, 'redlog attach a.txt')
        expect(r.err).toContain('[redlog] attach: not a regular file: a.txt')
        expect(r.rc, r.out + r.err).toBe(1)
      } finally { app.close() }
    })

    it('an answer with no error text is named by its status', async () => {
      const app = await serve({ kind: 'status', code: 401, body: '{}' })
      try {
        const r = await attach(app.port, { 'a.txt': 'x' }, 'redlog attach a.txt')
        expect(r.err).toContain('[redlog] attach: RedLog answered 401: a.txt')
        expect(r.rc, r.out + r.err).toBe(1)
      } finally { app.close() }
    })

    it('runs in a terminal that was stopped with `redlog stop`, and asks for the file once', async () => {
      const app = await serve({ kind: 'created' })
      try {
        const r = await attach(app.port, { 'scan.nmap': 'twelve bytes' }, 'redlog stop >/dev/null; redlog attach scan.nmap')
        expect(r.out).toContain('attached scan.nmap')
        expect(r.rc, r.out + r.err).toBe(0)
        expect(app.seen.filter((s) => s.url === '/api/artifact')).toHaveLength(1)
      } finally { app.close() }
    })
  })
}
