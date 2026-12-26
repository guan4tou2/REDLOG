import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildFirefoxArgs, certutilCommands, CA_NICKNAME, findCertutil, firefoxPrefs, firefoxUserJs, prepareFirefoxProfile, proxyHostPort } from '../src/main/services/firefox-profile'

const cfg = { proxy: 'http://127.0.0.1:6661', startUrl: '', extraArgs: [] as string[] }
const prefs = (c = cfg): Record<string, unknown> => Object.fromEntries(firefoxPrefs(c))

describe('the isolated Firefox profile', () => {
  it('starts on its own profile and never hands the launch to an open Firefox', () => {
    expect(buildFirefoxArgs(cfg, '/p/ff')).toEqual(['-no-remote', '-profile', '/p/ff', 'about:blank'])
    expect(buildFirefoxArgs({ startUrl: 'https://t.example/', extraArgs: ['-private-window', ''] }, '/p/ff'))
      .toEqual(['-no-remote', '-profile', '/p/ff', '-private-window', 'https://t.example/'])
  })

  it('sends every scheme, localhost included, through the capture proxy', () => {
    expect(prefs()).toMatchObject({
      'network.proxy.type': 1,
      'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': 6661,
      'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 6661,
      'network.proxy.share_proxy_settings': true,
      'network.proxy.allow_hijacking_localhost': true,
      'network.proxy.no_proxies_on': '.redlog-offline.invalid',
      'network.trr.mode': 5
    })
  })

  it('uses no proxy at all, not the system one, when none is configured', () => {
    const p = prefs({ ...cfg, proxy: '' })
    expect(p['network.proxy.type']).toBe(0)
    expect(Object.keys(p).some((k) => k.startsWith('network.proxy.http'))).toBe(false)
  })

  it('does not read the OS trust store', () => {
    expect(prefs()['security.enterprise_roots.enabled']).toBe(false)
  })

  it('keeps Firefox\'s own background services quiet, or pointed at a host the proxy skips', () => {
    const p = prefs()
    for (const k of ['app.update.auto', 'app.normandy.enabled', 'toolkit.telemetry.enabled', 'datareporting.healthreport.uploadEnabled',
      'browser.safebrowsing.malware.enabled', 'network.captive-portal-service.enabled', 'network.connectivity-service.enabled',
      'extensions.update.enabled', 'browser.search.suggest.enabled', 'network.prefetch-next']) expect(p[k], k).toBe(false)
    expect(String(p['services.settings.server'])).toMatch(/\.redlog-offline\.invalid\//)
  })

  it('writes the prefs as user.js lines Firefox reads', () => {
    const js = firefoxUserJs({ proxy: 'http://[::1]:7000', startUrl: 'https://t.example/"x' })
    expect(js).toContain('user_pref("network.proxy.http", "::1");')
    expect(js).toContain('user_pref("network.proxy.http_port", 7000);')
    expect(js).toContain('user_pref("browser.startup.homepage", "https://t.example/\\"x");')
    for (const line of js.trim().split('\n').slice(1)) expect(line).toMatch(/^user_pref\("[\w.-]+", .+\);$/)
  })

  it('reads the proxy URL forms the config holds', () => {
    expect(proxyHostPort('http://127.0.0.1:6661')).toEqual({ host: '127.0.0.1', port: 6661 })
    expect(proxyHostPort('http://proxy.lan')).toEqual({ host: 'proxy.lan', port: 80 })
    expect(proxyHostPort('not a url')).toBeNull()
    expect(proxyHostPort('')).toBeNull()
  })
})

describe('the capture CA in the Firefox profile only', () => {
  it('creates the profile database when it has none, then adds the CA as a TLS issuer', () => {
    expect(certutilCommands('/p/ff', '/ca.pem', false)).toEqual([
      ['-N', '-d', 'sql:/p/ff', '--empty-password'],
      ['-A', '-d', 'sql:/p/ff', '-n', CA_NICKNAME, '-t', 'C,,', '-i', '/ca.pem']
    ])
    expect(certutilCommands('/p/ff', '/ca.pem', true)).toEqual([['-A', '-d', 'sql:/p/ff', '-n', CA_NICKNAME, '-t', 'C,,', '-i', '/ca.pem']])
  })

  it('finds NSS certutil on PATH or where Homebrew and Debian put it, and never Windows\' own certutil.exe', () => {
    expect(findCertutil('darwin', '', (p) => p === '/opt/homebrew/bin/certutil')).toBe('/opt/homebrew/bin/certutil')
    expect(findCertutil('linux', `/x${path.delimiter}/y`, (p) => p === '/y/certutil')).toBe('/y/certutil')
    expect(findCertutil('linux', '', () => false)).toBeNull()
    expect(findCertutil('win32', 'C:\\Windows\\System32', () => true)).toBeNull()
  })

  // The real certutil is mocked at its boundary: `run` records the calls.
  it('writes user.js, runs certutil against the profile directory only, and says what it did', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-profile-'))
    const ca = path.join(dir, 'ca.pem'); fs.writeFileSync(ca, '-----BEGIN CERTIFICATE-----\n')
    const profile = path.join(dir, 'profile')
    const binDir = path.join(dir, 'bin'); fs.mkdirSync(binDir); fs.writeFileSync(path.join(binDir, 'certutil'), '')
    const calls: string[][] = []
    const trust = prepareFirefoxProfile(cfg, profile, ca, { platform: 'linux', envPath: binDir, run: (bin, args) => { calls.push([bin, ...args]) } })
    expect(trust).toBe('imported')
    expect(fs.readFileSync(path.join(profile, 'user.js'), 'utf8')).toContain('network.proxy.http_port", 6661')
    expect(calls.map((c) => c[0])).toEqual([path.posix.join(binDir, 'certutil'), path.posix.join(binDir, 'certutil')])
    for (const c of calls) expect(c).toContain(`sql:${profile}`)
    if (process.platform !== 'win32') expect(fs.statSync(profile).mode & 0o777).toBe(0o700)

    expect(prepareFirefoxProfile(cfg, profile, ca, { platform: 'linux', envPath: '/nowhere', run: () => {} })).toMatch(/^(no-certutil|imported)$/)
    expect(prepareFirefoxProfile(cfg, profile, null, { platform: 'linux', envPath: binDir, run: () => {} })).toBe('no-ca')
    expect(prepareFirefoxProfile(cfg, profile, ca, { platform: 'linux', envPath: binDir, run: () => { throw new Error('bad db') } })).toBe('failed')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
