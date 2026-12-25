import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { spawn, type ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, openSettingsPage, requireMitmdump, resizeMainWindow } from './helpers'

// #176: Burp Suite or Caido in front of RedLog, on the real app with the real
// mitmdump and its addon. The check sends one #220 verification request to the
// listener the operator names; it passes only when the addon reports that
// nonce, so a listener that answers by itself is told apart from a chain.
//
// The "upstream proxy" here is a stand-in: a few lines of Node that forward an
// absolute-form request to RedLog's listener, the way Burp's upstream rule
// does. With REDLOG_E2E_BURP_JAR (and REDLOG_E2E_BURP_JAVA) set, the same
// check also runs through a real headless Burp Suite whose upstream proxy is
// RedLog.

const SHOTS = process.env.REDLOG_E2E_SHOTS

function listen(handler: http.RequestListener): Promise<http.Server> {
  const server = http.createServer(handler)
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}
const portOf = (s: http.Server): number => (s.address() as AddressInfo).port

test.describe.serial('Burp or Caido in front of RedLog (#176)', () => {
  let app: ElectronApplication
  let page: Page
  let home: string
  let redlogPort = 0
  const servers: http.Server[] = []
  let burp: ChildProcess | null = null

  test.beforeAll(async () => {
    requireMitmdump()
    const launched = await launchWithTempHome()
    app = launched.app
    page = launched.page
    home = launched.tmpHome
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'e2e-upstream-chain')
    await page.evaluate(() => window.redlog.httpCapture.start())
    await expect.poll(() => page.evaluate(() => window.redlog.httpCapture.status()), { timeout: 45_000 })
      .toMatchObject({ state: 'running' })
    const status = await page.evaluate(() => window.redlog.httpCapture.status()) as { url: string }
    redlogPort = Number(new URL(status.url).port)
  })

  test.afterAll(async () => {
    for (const s of servers) s.close()
    burp?.kill()
    if (app) await app.close()
  })

  async function shot(name: string): Promise<void> {
    if (!SHOTS) return
    for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
      await resizeMainWindow(app, w, h)
      await page.waitForTimeout(300)
      await page.getByTestId('upstream-chain-result').or(page.getByTestId('upstream-chain')).first().scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(SHOTS, `${name}-${w}x${h}.png`) })
    }
    await resizeMainWindow(app, 1600, 1000)
  }

  async function checkThrough(listener: string): Promise<string | null> {
    await page.getByTestId('upstream-chain-listener').fill(listener)
    await page.getByTestId('upstream-chain-check').click()
    const result = page.getByTestId('upstream-chain-result')
    await expect(result).toBeVisible({ timeout: 15_000 })
    return result.getAttribute('data-outcome')
  }

  test('the guidance names RedLog’s listener, and a forwarding upstream passes', async () => {
    // Forwards what it is sent, as an upstream proxy rule does.
    const forwarder = await listen((req, res) => {
      const up = http.request({ host: '127.0.0.1', port: redlogPort, method: req.method, path: req.url, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res)
      })
      up.on('error', () => { res.writeHead(502); res.end() })
      req.pipe(up)
    })
    servers.push(forwarder)
    await openView(page, 'settings')
    await openSettingsPage(page, 'browser')
    await page.getByTestId('upstream-chain-toggle').click()
    await expect(page.getByTestId('upstream-chain-burp')).toContainText(String(redlogPort))
    await shot('chain-guidance-en')
    expect(await checkThrough(`127.0.0.1:${portOf(forwarder)}`)).toBe('reached')
    await shot('chain-reached-en')
  })

  test('a listener that answers without forwarding does not pass', async () => {
    const direct = await listen((_req, res) => { res.writeHead(502); res.end('no upstream') })
    servers.push(direct)
    expect(await checkThrough(`127.0.0.1:${portOf(direct)}`)).toBe('notForwarded')
    await shot('chain-not-forwarded-en')
  })

  test('nothing listening, RedLog’s own port, and an address off this machine are named', async () => {
    const closed = await listen(() => {})
    const port = portOf(closed)
    await new Promise<void>((r) => closed.close(() => r()))
    expect(await checkThrough(`127.0.0.1:${port}`)).toBe('refused')
    await shot('chain-refused-en')
    expect(await checkThrough(`127.0.0.1:${redlogPort}`)).toBe('self')
    expect(await checkThrough('192.0.2.1:8080')).toBe('notLoopback')
  })

  test('zh-TW', async () => {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'zh-TW'))
    await page.reload()
    await page.waitForSelector('[data-testid="view-root"]')
    await openView(page, 'settings')
    await openSettingsPage(page, 'browser')
    await page.getByTestId('upstream-chain-toggle').click()
    expect(await checkThrough('127.0.0.1:1')).toBe('refused')
    await shot('chain-refused-zh')
  })

  test('through a real Burp Suite whose upstream proxy is RedLog', async () => {
    const jar = process.env.REDLOG_E2E_BURP_JAR
    const java = process.env.REDLOG_E2E_BURP_JAVA ?? 'java'
    test.skip(!jar, 'REDLOG_E2E_BURP_JAR is not set: no real Burp run')
    const burpPort = 18000 + Math.floor(Math.random() * 1000)
    const cfg = join(home, 'burp-upstream.json')
    writeFileSync(cfg, JSON.stringify({
      proxy: { request_listeners: [{ certificate_mode: 'per_host', listen_mode: 'loopback_only', listener_port: burpPort, running: true }] },
      // `use_user_options: false`: the project's own rule, not the (empty) user one.
      project_options: { connections: { upstream_proxy: { use_user_options: false, servers: [
        { enabled: true, destination_host: '*', proxy_host: '127.0.0.1', proxy_port: redlogPort, auth_type: 'none' }
      ] } } }
    }))
    burp = spawn(java, ['-Djava.awt.headless=true', '-jar', jar!, `--config-file=${cfg}`], { stdio: ['pipe', 'ignore', 'ignore'] })
    burp.stdin?.write('y\n')
    await expect.poll(async () => {
      try { return (await fetch(`http://127.0.0.1:${burpPort}/`)).status > 0 } catch { return false }
    }, { timeout: 90_000, intervals: [1000] }).toBe(true)
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()
    await page.waitForSelector('[data-testid="view-root"]')
    await openView(page, 'settings')
    await openSettingsPage(page, 'browser')
    await page.getByTestId('upstream-chain-toggle').click()
    expect(await checkThrough(`127.0.0.1:${burpPort}`)).toBe('reached')
    await shot('chain-reached-burp-en')
  })
})
