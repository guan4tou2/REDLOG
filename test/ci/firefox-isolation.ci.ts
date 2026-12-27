// RedLog's isolated Firefox, against a real Firefox, a real proxy and a real
// mitmdump. CI only (vitest.firefox.config.ts): it starts a browser.
//
// 1. The generated profile (user.js, -no-remote -profile <tmp>) sends a page
//    load through the configured proxy, and the proxy sees it.
// 2. With the capture CA imported by certutil into that profile only, an
//    HTTPS origin loads through mitmdump; without the import, the TLS
//    handshake to mitmdump fails and the origin is never reached.
import { describe, it, expect, afterEach } from 'vitest'
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { createServer as createHttp, request as httpRequest, type Server } from 'node:http'
import { createServer as createHttps } from 'node:https'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { buildFirefoxArgs, prepareFirefoxProfile, findCertutil } from '../../src/main/services/firefox-profile'

const FIREFOX = process.env.REDLOG_FIREFOX ?? '/usr/bin/firefox'
const children: ChildProcess[] = []
const servers: Server[] = []
const dirs: string[] = []

afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL')
  for (const s of servers.splice(0)) s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const tmp = (name: string): string => { const d = mkdtempSync(join(tmpdir(), `ff-ci-${name}-`)); dirs.push(d); return d }
const listen = (s: Server): Promise<number> => new Promise((r) => { servers.push(s); s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)) })
const until = async (check: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (check()) return true; await new Promise((r) => setTimeout(r, 250)) }
  return check()
}

function launchFirefox(proxy: string, profile: string, url: string, caPath: string | null): string {
  const cfg = { proxy, startUrl: url, extraArgs: ['--headless'] }
  const trust = prepareFirefoxProfile(cfg, profile, caPath)
  const child = spawn(FIREFOX, buildFirefoxArgs(cfg, profile), { stdio: 'ignore', env: { ...process.env, MOZ_HEADLESS: '1' } })
  children.push(child)
  return trust
}

describe('the isolated Firefox profile, on a real Firefox', () => {
  it('has a Firefox and NSS certutil to test with', () => {
    expect(existsSync(FIREFOX), FIREFOX).toBe(true)
    expect(findCertutil(process.platform, process.env.PATH ?? '', existsSync)).not.toBeNull()
  })

  it('sends a page load through the configured proxy', async () => {
    let originHits = 0
    const origin = await listen(createHttp((_q, r) => { originHits++; r.end('<title>origin</title>') }))
    const seen: string[] = []
    const relayed: string[] = []
    // A plain forward proxy: it records the absolute URL when the request
    // arrives, relays it, and records it again once the origin has answered.
    // The test waits on the second: the first came before the relayed request
    // reached the origin, and a check of the origin right after it read 0 on
    // a slow runner (#449, run 51990417746).
    const proxy = await listen(createHttp((q, r) => {
      seen.push(q.url ?? '')
      const u = new URL(q.url ?? '')
      const up = httpRequest({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: q.method, headers: q.headers }, (res) => {
        relayed.push(q.url ?? '')
        r.writeHead(res.statusCode ?? 502, res.headers); res.pipe(r)
      })
      up.on('error', () => { r.statusCode = 502; r.end() })
      q.pipe(up)
    }))
    const url = `http://127.0.0.1:${origin}/through-the-proxy`
    launchFirefox(`http://127.0.0.1:${proxy}`, join(tmp('proxy'), 'profile'), url, null)
    expect(await until(() => relayed.includes(url), 45_000), `proxy saw: ${JSON.stringify(seen)}; origin answered: ${JSON.stringify(relayed)}`).toBe(true)
    // The origin answered that request, so it counted it before the proxy
    // recorded the answer.
    expect(originHits).toBeGreaterThan(0)
  })

  for (const imported of [true, false]) {
    it(imported ? 'loads an HTTPS origin through mitmdump once the CA is in its profile' : 'gets a certificate error from mitmdump without the CA import', async () => {
      const certDir = tmp('cert')
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
        '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem')], { stdio: 'ignore' })
      let originHits = 0
      const origin = await listen(createHttps({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (_q, r) => { originHits++; r.end('<title>tls origin</title>') }) as unknown as Server)
      // mitmdump makes its CA in this confdir on first start.
      const confdir = tmp('mitm')
      // A free port for mitmdump: bind one, read it, let it go.
      const probe = createHttp()
      const port = await new Promise<number>((r) => probe.listen(0, '127.0.0.1', () => r((probe.address() as AddressInfo).port)))
      await new Promise<void>((r) => probe.close(() => r()))
      const mitm = spawn('mitmdump', ['--listen-host', '127.0.0.1', '--listen-port', String(port), '--set', `confdir=${confdir}`, '--ssl-insecure', '-q'], { stdio: 'ignore' })
      children.push(mitm)
      const ca = join(confdir, 'mitmproxy-ca-cert.pem')
      expect(await until(() => existsSync(ca), 30_000), 'mitmdump wrote its CA').toBe(true)
      await new Promise((r) => setTimeout(r, 1500))

      const profile = join(tmp('tls'), 'profile')
      const trust = launchFirefox(`http://127.0.0.1:${port}`, profile, `https://127.0.0.1:${origin}/tls`, imported ? ca : null)
      expect(trust).toBe(imported ? 'imported' : 'no-ca')
      if (imported) {
        // In this profile's database, and it is the only place it was written.
        const listed = execFileSync(findCertutil(process.platform, process.env.PATH ?? '', existsSync)!, ['-L', '-d', `sql:${profile}`], { encoding: 'utf8' })
        expect(listed).toContain('RedLog capture CA')
        expect(await until(() => originHits > 0, 45_000), 'the origin was reached through mitmdump').toBe(true)
      } else {
        expect(await until(() => originHits > 0, 20_000), 'the origin must not be reached: Firefox refuses the mitm certificate').toBe(false)
      }
    })
  }
})
