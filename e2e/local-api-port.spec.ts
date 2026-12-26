import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { launchWithTempHome, openTestProject, openView, openSettingsPage } from './helpers'

// C3.2: Settings, About moves the local API to another port, on 127.0.0.1,
// and rotates the open project's token.
// The real app and its real listener; the ports are free ones of this machine.

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) })
  })
}

function health(port: number): Promise<number | 'refused'> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', agent: false }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
    req.on('error', () => resolve('refused'))
  })
}

test.describe('local API port', () => {
  let app: ElectronApplication
  let page: Page
  let home: string
  test.beforeAll(async () => {
    const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
    app = launched.app; page = launched.page; home = launched.tmpHome
  })
  test.afterAll(async () => { if (app) await app.close() })

  test('Move binds the new port, closes the old one, and a taken port leaves the API where it was', async () => {
    test.setTimeout(60_000)
    await openTestProject(page, 'local-api-port')
    await openView(page, 'settings')
    await openSettingsPage(page, 'about')
    const portFile = path.join(home, '.redlog', 'api-port')
    const from = Number(fs.readFileSync(portFile, 'utf8'))
    const field = page.getByTestId('local-api-port').locator('input')
    await expect(field).toHaveValue(String(from))

    const to = await freePort()
    await field.fill(String(to))
    await page.getByTestId('local-api-move').click()
    await expect(page.getByTestId('local-api-port').getByRole('status')).toBeVisible()
    await expect.poll(() => fs.readFileSync(portFile, 'utf8')).toBe(String(to))
    expect(await health(to)).toBe(200)
    expect(await health(from)).toBe('refused')
    expect(JSON.parse(fs.readFileSync(path.join(home, '.redlog', 'api-prefs.json'), 'utf8'))).toEqual({ port: to })

    const holder = net.createServer()
    await new Promise<void>((r) => holder.listen(0, '127.0.0.1', () => r()))
    const taken = (holder.address() as net.AddressInfo).port
    try {
      await field.fill(String(taken))
      await page.getByTestId('local-api-move').click()
      await expect(page.getByTestId('local-api-error')).toBeVisible()
      expect(fs.readFileSync(portFile, 'utf8')).toBe(String(to))
      expect(await health(to)).toBe(200)
    } finally {
      holder.close()
    }
  })

  test('Rotate asks first, then the old token is refused and the new one is where the page says', async () => {
    test.setTimeout(60_000)
    await openView(page, 'settings')
    await openSettingsPage(page, 'about')
    const tokenFile = path.join(home, '.redlog', 'api-token')
    const port = Number(fs.readFileSync(path.join(home, '.redlog', 'api-port'), 'utf8'))
    const before = fs.readFileSync(tokenFile, 'utf8').trim()
    const status = (token: string): Promise<number> => fetch(`http://127.0.0.1:${port}/api/status`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.status)
    expect(await status(before)).toBe(200)

    await page.getByTestId('local-api-rotate').click()
    const dialog = page.getByTestId('confirm-content')
    await expect(dialog).toBeVisible()
    const confirmButton = page.getByTestId('confirm-actions').getByRole('button').last()
    await expect(confirmButton).toBeDisabled()
    await dialog.getByRole('checkbox').check()
    await confirmButton.click()

    await expect(page.getByTestId('local-api-rotated')).toContainText(tokenFile)
    const after = fs.readFileSync(tokenFile, 'utf8').trim()
    expect(after).not.toBe(before)
    expect(await status(before)).toBe(401)
    expect(await status(after)).toBe(200)
    await expect(page.getByTestId('local-api-rotated')).not.toContainText(after)
  })
})
