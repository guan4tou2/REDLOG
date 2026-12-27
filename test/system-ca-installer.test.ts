import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CaInstallLedger, EXIT_CHANGED, installCommand, installSystemCa, isRedLogCa, parseCert, parseReadBack, readBackCommand,
  readCaCert, removeCommand, removeSystemCa, storeFor, wasCancelled, type CaCert, type Run, type RunResult
} from '../src/main/services/system-ca-installer'

// Path B: the system CA install, with the OS replaced at `run`. Nothing here
// runs security, certutil, osascript or PowerShell, or touches a store.
// The certificates are throwaway self-signed fixtures; their keys were not kept.
const FIX = path.join(__dirname, 'fixtures', 'system-ca')
const pemOf = (f: string): string => fs.readFileSync(path.join(FIX, f), 'utf8')
const CA = parseCert(pemOf('ca-mitmproxy.pem'))!
const OTHER_MITM = parseCert(pemOf('ca-mitmproxy-other.pem'))!
const FOREIGN = parseCert(pemOf('ca-foreign.pem'))!

let dir: string
let ledger: CaInstallLedger
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ledger-')); ledger = new CaInstallLedger(dir) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })
/** The store as `security find-certificate -a -Z -p` lists it, or Windows' read-back. */
const listing = (certs: CaCert[], store: 'mac' | 'win'): string => store === 'win'
  ? (certs[0]?.der ?? '')
  : certs.map((c) => `SHA-256 hash: ${'00'.repeat(32)}\nSHA-1 hash: ${c.sha1}\n${c.pem}`).join('')

/** A fake OS: each call is recorded; read-backs answer from `store`, and the
 *  install and remove steps change it as the real ones would. */
function fakeOs(platform: 'mac' | 'win', opts: { step?: RunResult; installs?: CaCert } = {}) {
  const store: CaCert[] = []
  const calls: Array<{ cmd: string; args: string[] }> = []
  const run: Run = async (cmd, args) => {
    calls.push({ cmd, args })
    const text = args.join(' ')
    if (/find-certificate|Get-Item/.test(text)) return ok(listing(store.filter((c) => text.includes('Get-Item') ? text.includes(c.sha1) : true), platform))
    const step = opts.step ?? ok()
    if (step.code === 0) {
      if (/add-trusted-cert|\$s\.Add/.test(text)) store.push(opts.installs ?? CA)
      else if (/delete-certificate|Remove-Item -LiteralPath 'Cert:/.test(text)) store.splice(0)
    }
    return step
  }
  return { run, calls, store }
}
const deps = (run: Run, platform: NodeJS.Platform = 'darwin') => ({ platform, run, readCa: () => CA, now: () => 1_700_000_000_000 })

describe('the certificate RedLog trusts', () => {
  it('is exactly one certificate, re-encoded by Node, never the file as it lies', () => {
    const file = path.join(dir, 'ca.pem')
    fs.writeFileSync(file, pemOf('ca-mitmproxy.pem') + pemOf('ca-foreign.pem') + '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n')
    const c = readCaCert(file)!
    expect(c.sha1).toBe(CA.sha1)
    expect(c.pem.match(/BEGIN CERTIFICATE/g)).toHaveLength(1)
    expect(c.pem).not.toContain('PRIVATE KEY')
  })

  it('is mitmproxy\'s by its subject', () => {
    expect(isRedLogCa(CA)).toBe(true)
    expect(isRedLogCa(FOREIGN)).toBe(false)
  })

  it('installs only on macOS and Windows', () => {
    expect(storeFor('darwin')).toBe('macos-system')
    expect(storeFor('win32')).toBe('windows-currentuser-root')
    expect(storeFor('linux')).toBeNull()
  })
})

describe('the commands', () => {
  it('macOS: a root-owned copy checked by SHA-1, SSL trust only, in the System keychain, with a prompt that names it', () => {
    const { cmd, args } = installCommand('macos-system', CA)
    expect(cmd).toBe('/usr/bin/osascript')
    const script = args[1]
    expect(script).toContain('/usr/bin/mktemp /tmp/redlog-ca.XXXXXX')
    expect(script).toContain(Buffer.from(CA.pem).toString('base64'))
    expect(script).toContain(`[ \\"$fp\\" != \\"${CA.sha1}\\" ]`)
    expect(script).toContain(`exit ${EXIT_CHANGED}`)
    expect(script).toContain('add-trusted-cert -d -r trustRoot -p ssl -k /Library/Keychains/System.keychain \\"$t\\"')
    expect(script).toContain(`with prompt "RedLog wants to trust its capture certificate (SHA-1 ${CA.sha1}) for SSL in the System keychain" with administrator privileges`)
    expect(script.indexOf('fingerprint -sha1')).toBeLessThan(script.indexOf('add-trusted-cert'))
    expect(script).not.toMatch(/login\.keychain|mitmproxy-ca-cert\.pem/)
  })

  it('Windows: CurrentUser Root, no elevation, built in memory and checked by thumbprint, no file', () => {
    const { cmd, args } = installCommand('windows-currentuser-root', CA)
    expect(cmd).toBe('powershell.exe')
    const script = args.at(-1)!
    expect(script).toContain(`[Convert]::FromBase64String('${CA.der}')`)
    expect(script).toContain(`if ($c.Thumbprint -ne '${CA.sha1}') { exit ${EXIT_CHANGED} }`)
    expect(script).toContain("X509Store -ArgumentList 'Root', 'CurrentUser'")
    expect(script.indexOf('Thumbprint')).toBeLessThan(script.indexOf('$s.Add($c)'))
    expect(script).not.toMatch(/RunAs|LocalMachine|WriteAllBytes|-FilePath/)
  })

  it('Windows: a profile path with a space never reaches the command, since nothing is written to disk', () => {
    const prev = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = 'C:\\Users\\John Smith\\AppData\\Local'
    try {
      for (const c of [installCommand('windows-currentuser-root', CA), removeCommand('windows-currentuser-root', { sha1: CA.sha1, pem: CA.pem }), readBackCommand('windows-currentuser-root', CA.sha1)]) {
        expect(c.args.join(' ')).not.toContain('John Smith')
      }
    } finally {
      if (prev === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = prev
    }
  })

  it('removes by thumbprint only: Cert:\\CurrentUser\\Root\\<sha1> on Windows, remove-trusted-cert and delete-certificate -Z on macOS', () => {
    expect(removeCommand('windows-currentuser-root', { sha1: CA.sha1, pem: CA.pem }).args.at(-1))
      .toBe(`$ErrorActionPreference = 'Stop'; Remove-Item -LiteralPath 'Cert:\\CurrentUser\\Root\\${CA.sha1}'`)
    const mac = removeCommand('macos-system', { sha1: CA.sha1, pem: CA.pem }).args[1]
    expect(mac).toContain('/usr/bin/security remove-trusted-cert -d \\"$t\\"')
    expect(mac).toContain(`delete-certificate -Z ${CA.sha1} /Library/Keychains/System.keychain`)
    expect(mac).toContain(`with prompt "RedLog wants to remove its capture certificate (SHA-1 ${CA.sha1}) from the System keychain"`)
  })

  it('refuses anything that is not a fingerprint', () => {
    expect(() => removeCommand('macos-system', { sha1: 'AB; rm -rf /', pem: '' })).toThrow()
    expect(() => readBackCommand('windows-currentuser-root', "x'; Remove-Item")).toThrow()
  })

  it('matches a read-back by the certificate\'s own SHA-1, not the hash lines beside it', () => {
    const lying = `SHA-1 hash: ${CA.sha1}\n${FOREIGN.pem}SHA-1 hash: ${FOREIGN.sha1}\n${CA.pem}`
    expect(parseReadBack('macos-system', CA.sha1, lying)?.der).toBe(CA.der)
    expect(parseReadBack('macos-system', OTHER_MITM.sha1, lying)).toBeNull()
    expect(parseReadBack('windows-currentuser-root', CA.sha1, CA.der + '\r\n')?.der).toBe(CA.der)
    expect(parseReadBack('windows-currentuser-root', CA.sha1, '')).toBeNull()
  })

  it('knows a dismissed prompt from a failure', () => {
    expect(wasCancelled('execution error: User canceled. (-128)')).toBe(true)
    expect(wasCancelled('Exception calling "Add": The operation was canceled by the user.')).toBe(true)
    expect(wasCancelled('SecTrustSettingsSetTrustSettings: The authorization was denied')).toBe(false)
  })
})

describe('installing, recorded in the ledger only once the store holds it', () => {
  for (const [platform, p] of [['mac', 'darwin'], ['win', 'win32']] as const) {
    it(`${platform}: installs, reads the store back by SHA-1, then records the PEM`, async () => {
      const os_ = fakeOs(platform)
      const r = await installSystemCa(ledger, CA.sha1.toLowerCase(), deps(os_.run, p))
      expect(r).toEqual({ ok: true, entry: { sha1: CA.sha1, store: storeFor(p), at: 1_700_000_000_000, by: 'redlog', pem: CA.pem } })
      expect(os_.calls).toHaveLength(2)
      expect(ledger.list()).toHaveLength(1)
      expect(fs.readdirSync(path.join(dir, 'host-changes'))).toEqual(['ca-installs.json'])
    })
  }

  it('records nothing when the store does not hold the certificate afterwards', async () => {
    const os_ = fakeOs('mac', { installs: OTHER_MITM })
    expect(await installSystemCa(ledger, CA.sha1, deps(os_.run))).toMatchObject({ ok: false, reason: 'failed' })
    expect(ledger.list()).toEqual([])
  })

  it('records an install the store cannot be read back for, marked unconfirmed', async () => {
    const os_ = fakeOs('mac')
    const unreadable: Run = async (cmd, args) => /find-certificate/.test(args.join(' ')) ? { code: 1, stdout: '', stderr: 'SecKeychainSearchCopyNext: failed' } : os_.run(cmd, args)
    const r = await installSystemCa(ledger, CA.sha1, deps(unreadable))
    expect(r).toMatchObject({ ok: true, entry: { sha1: CA.sha1, unconfirmed: true } })
    expect(ledger.list()).toEqual([expect.objectContaining({ sha1: CA.sha1, unconfirmed: true })])
    // Remove still makes its own checks on it, once the store can be read.
    expect(await removeSystemCa(ledger, CA.sha1, deps(os_.run))).toMatchObject({ ok: true })
    expect(ledger.list()).toEqual([])
  })

  it('uses a mismatch exit code that security, osascript and PowerShell never return', () => {
    expect(EXIT_CHANGED).toBe(87)
  })

  it('records nothing when the prompt is cancelled, the OS refuses, or the copy in the step is not the confirmed certificate', async () => {
    expect(await installSystemCa(ledger, CA.sha1, deps(fakeOs('mac', { step: { code: 1, stdout: '', stderr: 'User canceled. (-128)' } }).run))).toMatchObject({ ok: false, reason: 'cancelled' })
    expect(await installSystemCa(ledger, CA.sha1, deps(fakeOs('win', { step: { code: 1, stdout: '', stderr: 'access denied' } }).run, 'win32'))).toMatchObject({ ok: false, reason: 'failed', error: 'access denied' })
    expect(await installSystemCa(ledger, CA.sha1, deps(fakeOs('mac', { step: { code: EXIT_CHANGED, stdout: '', stderr: '' } }).run))).toEqual({ ok: false, reason: 'changed' })
    expect(ledger.list()).toEqual([])
    expect(fs.existsSync(path.join(dir, 'host-changes'))).toBe(false)
  })

  it('runs nothing for a CA that is not the one confirmed, not mitmproxy\'s, missing, or on Linux', async () => {
    const os_ = fakeOs('mac')
    expect(await installSystemCa(ledger, OTHER_MITM.sha1, deps(os_.run))).toEqual({ ok: false, reason: 'changed' })
    expect(await installSystemCa(ledger, FOREIGN.sha1, { ...deps(os_.run), readCa: () => FOREIGN })).toEqual({ ok: false, reason: 'not-redlog' })
    expect(await installSystemCa(ledger, CA.sha1, { ...deps(os_.run), readCa: () => null })).toEqual({ ok: false, reason: 'no-ca' })
    expect(await installSystemCa(ledger, CA.sha1, deps(os_.run, 'linux'))).toEqual({ ok: false, reason: 'unsupported' })
    expect(await installSystemCa(ledger, 'not a hash', deps(os_.run))).toEqual({ ok: false, reason: 'changed' })
    expect(os_.calls).toEqual([])
  })
})

describe('removing exactly what was recorded', () => {
  for (const [platform, p] of [['mac', 'darwin'], ['win', 'win32']] as const) {
    it(`${platform}: reads the store first, removes, confirms it is gone, then forgets it`, async () => {
      const os_ = fakeOs(platform)
      await installSystemCa(ledger, CA.sha1, deps(os_.run, p))
      os_.calls.splice(0)
      expect(await removeSystemCa(ledger, CA.sha1, deps(os_.run, p))).toMatchObject({ ok: true })
      expect(os_.calls).toHaveLength(3)
      expect(os_.calls[1].args.join(' ')).toContain(CA.sha1)
      expect(ledger.list()).toEqual([])
    })
  }

  it('refuses when the store holds a different certificate under that fingerprint', async () => {
    const os_ = fakeOs('win')
    await installSystemCa(ledger, CA.sha1, deps(os_.run, 'win32'))
    // The ledger is edited by hand to name the foreign root's thumbprint with RedLog's PEM.
    const file = path.join(dir, 'host-changes', 'ca-installs.json')
    const v = JSON.parse(fs.readFileSync(file, 'utf8'))
    v.entries[0].sha1 = FOREIGN.sha1
    fs.writeFileSync(file, JSON.stringify(v))
    os_.store.splice(0, 1, FOREIGN)
    os_.calls.splice(0)
    expect(await removeSystemCa(ledger, FOREIGN.sha1, deps(os_.run, 'win32'))).toEqual({ ok: false, reason: 'mismatch' })
    expect(os_.calls).toHaveLength(1)
    expect(ledger.list()).toHaveLength(1)
  })

  it('keeps the record when the removal did not happen', async () => {
    const good = fakeOs('mac')
    await installSystemCa(ledger, CA.sha1, deps(good.run))
    const cancelled: Run = async (cmd, args) => /find-certificate/.test(args.join(' ')) ? ok(listing([CA], 'mac')) : { code: 1, stdout: '', stderr: 'User canceled. (-128)' }
    expect(await removeSystemCa(ledger, CA.sha1, deps(cancelled))).toMatchObject({ ok: false, reason: 'cancelled' })
    expect(ledger.list()).toHaveLength(1)
  })

  it('forgets a record whose certificate is already gone, without running anything privileged', async () => {
    await installSystemCa(ledger, CA.sha1, deps(fakeOs('mac').run))
    const empty = fakeOs('mac')
    expect(await removeSystemCa(ledger, CA.sha1, deps(empty.run))).toMatchObject({ ok: true })
    expect(empty.calls).toHaveLength(1)
    expect(empty.calls[0].cmd).toBe('/usr/bin/security')
  })

  it('never takes a failed read for "already gone": the record stays and nothing privileged runs', async () => {
    await installSystemCa(ledger, CA.sha1, deps(fakeOs('mac').run))
    const before = fs.readFileSync(path.join(dir, 'host-changes', 'ca-installs.json'), 'utf8')
    for (const [platform, p, re] of [['mac', 'darwin', /find-certificate/], ['win', 'win32', /Get-Item/]] as const) {
      const calls: string[] = []
      const failing: Run = async (cmd, args) => { calls.push(args.join(' ')); return re.test(args.join(' ')) ? { code: 1, stdout: '', stderr: 'read failed' } : ok() }
      if (platform === 'win') { ledger.add({ ...ledger.list()[0], store: 'windows-currentuser-root' }) }
      const r = await removeSystemCa(ledger, CA.sha1, deps(failing, p))
      expect(r).toMatchObject({ ok: false, reason: 'failed' })
      expect(calls).toHaveLength(1)
    }
    expect(ledger.find(CA.sha1, 'macos-system')).not.toBeNull()
    expect(ledger.find(CA.sha1, 'windows-currentuser-root')).not.toBeNull()
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'host-changes', 'ca-installs.json'), 'utf8')).entries[0]).toEqual(JSON.parse(before).entries[0])
  })

  it('refuses a fingerprint RedLog did not record, and reads a damaged ledger as empty', async () => {
    const os_ = fakeOs('mac')
    expect(await removeSystemCa(ledger, OTHER_MITM.sha1, deps(os_.run))).toEqual({ ok: false, reason: 'not-recorded' })
    expect(os_.calls).toEqual([])
    fs.mkdirSync(path.join(dir, 'host-changes'))
    fs.writeFileSync(path.join(dir, 'host-changes', 'ca-installs.json'), '{ not json')
    expect(ledger.list()).toEqual([])
  })
})
