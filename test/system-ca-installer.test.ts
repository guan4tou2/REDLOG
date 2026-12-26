import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CaInstallLedger, elevatedCommand, installSystemCa, removeSystemCa, storeFor, wasCancelled, type Run } from '../src/main/services/system-ca-installer'

// Path B: the system CA install, with the OS mocked at `run`. Nothing here
// touches a keychain or a certificate store.
const SHA1 = 'AB'.repeat(20)
const OTHER = 'CD'.repeat(20)
const CA = { path: '/home/op/.mitmproxy/mitmproxy-ca-cert.pem', sha1: SHA1 }

let dir: string
let ledger: CaInstallLedger
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ledger-')); ledger = new CaInstallLedger(dir) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const recorder = (result: { code: number | null; stderr: string } = { code: 0, stderr: '' }): { run: Run; calls: Array<[string, string[]]> } => {
  const calls: Array<[string, string[]]> = []
  return { calls, run: async (cmd, args) => { calls.push([cmd, args]); return result } }
}

describe('the elevated commands', () => {
  it('macOS: the System keychain, behind the administrator prompt, never the login keychain', () => {
    const install = elevatedCommand('install', 'macos-system', CA)
    expect(install.cmd).toBe('/usr/bin/osascript')
    expect(install.args).toEqual(['-e', `do shell script "/usr/bin/security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain '/home/op/.mitmproxy/mitmproxy-ca-cert.pem'" with administrator privileges`])
    const remove = elevatedCommand('remove', 'macos-system', { sha1: SHA1 })
    expect(remove.args[1]).toBe(`do shell script "/usr/bin/security delete-certificate -Z ${SHA1} /Library/Keychains/System.keychain" with administrator privileges`)
    for (const c of [install, remove]) expect(c.args.join(' ')).not.toMatch(/login\.keychain/)
  })

  it('Windows: LocalMachine Root through an elevated certutil, removal by the recorded SHA-1', () => {
    const install = elevatedCommand('install', 'windows-localmachine-root', { path: "C:\\Users\\o'p\\ca.pem", sha1: SHA1 })
    expect(install.cmd).toBe('powershell.exe')
    expect(install.args.at(-1)).toBe("$p = Start-Process -FilePath certutil.exe -ArgumentList '-addstore','Root','C:\\Users\\o''p\\ca.pem' -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode")
    expect(elevatedCommand('remove', 'windows-localmachine-root', { sha1: SHA1 }).args.at(-1)).toContain(`'-delstore','Root','${SHA1}'`)
    expect(install.args.at(-1)).not.toContain('-user')
  })

  it('refuses anything that is not a fingerprint', () => {
    expect(() => elevatedCommand('remove', 'macos-system', { sha1: 'AB; rm -rf /' })).toThrow()
  })

  it('knows a dismissed prompt from a failure', () => {
    expect(wasCancelled('execution error: User canceled. (-128)')).toBe(true)
    expect(wasCancelled('Start-Process : This command cannot be run due to the error: The operation was canceled by the user.')).toBe(true)
    expect(wasCancelled('SecTrustSettingsSetTrustSettings: The authorization was denied')).toBe(false)
  })

  it('installs only on macOS and Windows', () => {
    expect(storeFor('darwin')).toBe('macos-system')
    expect(storeFor('win32')).toBe('windows-localmachine-root')
    expect(storeFor('linux')).toBeNull()
  })
})

describe('installing and removing, recorded in the ledger', () => {
  const deps = (run: Run, platform: NodeJS.Platform = 'darwin') => ({ platform, run, readCa: () => CA, now: () => 1_700_000_000_000 })

  it('records an install the OS accepted', async () => {
    const r = recorder()
    expect(await installSystemCa(ledger, SHA1.toLowerCase(), deps(r.run))).toEqual({ ok: true, entry: { sha1: SHA1, store: 'macos-system', at: 1_700_000_000_000, by: 'redlog' } })
    expect(r.calls).toHaveLength(1)
    expect(ledger.list()).toEqual([{ sha1: SHA1, store: 'macos-system', at: 1_700_000_000_000, by: 'redlog' }])
    expect(fs.readdirSync(path.join(dir, 'host-changes'))).toEqual(['ca-installs.json'])
  })

  it('writes nothing when the prompt is cancelled or the OS refuses', async () => {
    expect(await installSystemCa(ledger, SHA1, deps(recorder({ code: 1, stderr: 'User canceled. (-128)' }).run))).toMatchObject({ ok: false, reason: 'cancelled' })
    expect(await installSystemCa(ledger, SHA1, deps(recorder({ code: 1, stderr: 'authorization was denied' }).run))).toMatchObject({ ok: false, reason: 'failed', error: 'authorization was denied' })
    expect(await installSystemCa(ledger, SHA1, deps(recorder({ code: null, stderr: 'spawn ENOENT' }).run, 'win32'))).toMatchObject({ ok: false, reason: 'failed' })
    expect(ledger.list()).toEqual([])
    expect(fs.existsSync(path.join(dir, 'host-changes'))).toBe(false)
  })

  it('does not run when the CA on disk is not the one the operator confirmed, or on Linux', async () => {
    const r = recorder()
    expect(await installSystemCa(ledger, OTHER, deps(r.run))).toEqual({ ok: false, reason: 'changed' })
    expect(await installSystemCa(ledger, SHA1, { ...deps(r.run), readCa: () => null })).toEqual({ ok: false, reason: 'no-ca' })
    expect(await installSystemCa(ledger, SHA1, deps(r.run, 'linux'))).toEqual({ ok: false, reason: 'unsupported' })
    expect(r.calls).toEqual([])
  })

  it('removes exactly the recorded certificate, and keeps the record when the removal did not happen', async () => {
    await installSystemCa(ledger, SHA1, deps(recorder().run))
    const cancelled = recorder({ code: 1, stderr: 'User canceled. (-128)' })
    expect(await removeSystemCa(ledger, SHA1, deps(cancelled.run))).toMatchObject({ ok: false, reason: 'cancelled' })
    expect(ledger.list()).toHaveLength(1)
    const ok = recorder()
    expect(await removeSystemCa(ledger, SHA1, deps(ok.run))).toMatchObject({ ok: true })
    expect(ok.calls[0][1][1]).toContain(`-Z ${SHA1} `)
    expect(ledger.list()).toEqual([])
  })

  it('refuses to remove a certificate RedLog did not record', async () => {
    const r = recorder()
    expect(await removeSystemCa(ledger, OTHER, deps(r.run))).toEqual({ ok: false, reason: 'not-recorded' })
    expect(r.calls).toEqual([])
  })

  it('reads a damaged ledger as empty', () => {
    fs.mkdirSync(path.join(dir, 'host-changes'))
    fs.writeFileSync(path.join(dir, 'host-changes', 'ca-installs.json'), '{ not json')
    expect(ledger.list()).toEqual([])
    fs.writeFileSync(path.join(dir, 'host-changes', 'ca-installs.json'), JSON.stringify({ entries: [{ sha1: 'x', store: 'macos-system', at: 1 }] }))
    expect(ledger.list()).toEqual([])
  })
})
