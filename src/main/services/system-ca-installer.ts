// Path B (the operator's own browser): put RedLog's capture CA in the
// machine's trust store, and take it out again, on the operator's explicit
// confirmation. macOS and Windows only.
//
// - The store is the system one: the macOS System keychain and Windows
//   LocalMachine\Root, behind the OS's own administrator prompt. That prompt
//   is the consent, and it keeps RedLog out of the login keychain entirely.
// - Install and remove both name the one certificate RedLog recorded, by its
//   SHA-1. The file is read again before an install and refused if its
//   fingerprint is not the one the operator confirmed.
// - Every install RedLog made is in a ledger under userData, which Host
//   Changes reads. A refused or cancelled prompt writes nothing.
//
// Everything that touches the OS goes through `run`, which tests replace.

import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readMitmproxyCa, type MitmproxyCa } from '../../core/hooks-manager'

export type CaStore = 'macos-system' | 'windows-localmachine-root'

export interface CaInstallEntry {
  sha1: string
  store: CaStore
  at: number
  by: 'redlog'
}

export type CaInstallFailure = 'unsupported' | 'no-ca' | 'changed' | 'cancelled' | 'failed' | 'not-recorded'
export type CaInstallResult = { ok: true; entry: CaInstallEntry } | { ok: false; reason: CaInstallFailure; error?: string }

export interface RunResult { code: number | null; stderr: string }
export type Run = (cmd: string, args: string[]) => Promise<RunResult>

const SYSTEM_KEYCHAIN = '/Library/Keychains/System.keychain'
const SHA1 = /^[0-9A-F]{40}$/

export function storeFor(platform: NodeJS.Platform): CaStore | null {
  return platform === 'darwin' ? 'macos-system' : platform === 'win32' ? 'windows-localmachine-root' : null
}

/** AppleScript string literal. */
const asQuote = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
/** POSIX single-quoted word. */
const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
/** PowerShell single-quoted string. */
const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`

/** The elevated command for each step, as the OS's administrator prompt runs
 *  it. Exported so the exact arguments are tested. */
export function elevatedCommand(op: 'install' | 'remove', store: CaStore, target: { path?: string; sha1: string }): { cmd: string; args: string[] } {
  if (!SHA1.test(target.sha1)) throw new Error('not a SHA-1 fingerprint')
  if (store === 'macos-system') {
    const shell = op === 'install'
      ? `/usr/bin/security add-trusted-cert -d -r trustRoot -k ${SYSTEM_KEYCHAIN} ${shQuote(target.path ?? '')}`
      : `/usr/bin/security delete-certificate -Z ${target.sha1} ${SYSTEM_KEYCHAIN}`
    return { cmd: '/usr/bin/osascript', args: ['-e', `do shell script ${asQuote(shell)} with administrator privileges`] }
  }
  const certutilArgs = op === 'install' ? ['-addstore', 'Root', target.path ?? ''] : ['-delstore', 'Root', target.sha1]
  const script = `$p = Start-Process -FilePath certutil.exe -ArgumentList ${certutilArgs.map(psQuote).join(',')} -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode`
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
}

/** The prompt was dismissed rather than failed: osascript says -128, and
 *  PowerShell's Start-Process says the operation was canceled. */
export function wasCancelled(stderr: string): boolean {
  return /\(-128\)|User canceled|canceled by the user|cancelled by the user/i.test(stderr)
}

/** Asynchronous: the administrator prompt can stay open for minutes, and the
 *  main process must not stop while it does. */
export const defaultRun: Run = (cmd, args) => new Promise((resolve) => {
  let stderr = ''
  const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  child.stderr?.setEncoding('utf8').on('data', (d: string) => { stderr += d })
  child.on('error', (e) => resolve({ code: null, stderr: stderr + String(e) }))
  child.on('close', (code) => resolve({ code, stderr }))
})

export class CaInstallLedger {
  private readonly file: string
  constructor(userDataDir: string) { this.file = join(userDataDir, 'host-changes', 'ca-installs.json') }

  list(): CaInstallEntry[] {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')) as { entries?: unknown }
      if (!Array.isArray(v.entries)) return []
      return v.entries.filter((e): e is CaInstallEntry => !!e && typeof e === 'object'
        && SHA1.test((e as CaInstallEntry).sha1)
        && ((e as CaInstallEntry).store === 'macos-system' || (e as CaInstallEntry).store === 'windows-localmachine-root')
        && typeof (e as CaInstallEntry).at === 'number')
    } catch { return [] }
  }

  find(sha1: string, store: CaStore): CaInstallEntry | null {
    return this.list().find((e) => e.sha1 === sha1 && e.store === store) ?? null
  }

  private write(entries: CaInstallEntry[]): void {
    const dir = join(this.file, '..')
    mkdirSync(dir, { recursive: true })
    const tmp = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2) + '\n', { mode: 0o600 })
      renameSync(tmp, this.file)
    } catch (e) {
      rmSync(tmp, { force: true })
      throw e
    }
  }

  add(entry: CaInstallEntry): void {
    this.write([...this.list().filter((e) => !(e.sha1 === entry.sha1 && e.store === entry.store)), entry])
  }

  remove(sha1: string, store: CaStore): void {
    this.write(this.list().filter((e) => !(e.sha1 === sha1 && e.store === store)))
  }
}

export interface InstallerDeps {
  platform?: NodeJS.Platform
  run?: Run
  readCa?: () => MitmproxyCa | null
  now?: () => number
}

/** Install the CA the operator confirmed, by its fingerprint. */
export async function installSystemCa(ledger: CaInstallLedger, confirmedSha1: string, deps: InstallerDeps = {}): Promise<CaInstallResult> {
  const store = storeFor(deps.platform ?? process.platform)
  if (!store) return { ok: false, reason: 'unsupported' }
  const ca = (deps.readCa ?? readMitmproxyCa)()
  if (!ca) return { ok: false, reason: 'no-ca' }
  if (ca.sha1 !== confirmedSha1.toUpperCase()) return { ok: false, reason: 'changed' }
  const { cmd, args } = elevatedCommand('install', store, { path: ca.path, sha1: ca.sha1 })
  const r = await (deps.run ?? defaultRun)(cmd, args)
  if (r.code !== 0) return { ok: false, reason: wasCancelled(r.stderr) ? 'cancelled' : 'failed', error: r.stderr.trim() || undefined }
  const entry: CaInstallEntry = { sha1: ca.sha1, store, at: (deps.now ?? Date.now)(), by: 'redlog' }
  ledger.add(entry)
  return { ok: true, entry }
}

/** Remove exactly the certificate the ledger recorded. Not one in the ledger
 *  is refused: RedLog only takes out what it put in. */
export async function removeSystemCa(ledger: CaInstallLedger, sha1: string, deps: InstallerDeps = {}): Promise<CaInstallResult> {
  const store = storeFor(deps.platform ?? process.platform)
  if (!store) return { ok: false, reason: 'unsupported' }
  const entry = ledger.find(sha1.toUpperCase(), store)
  if (!entry) return { ok: false, reason: 'not-recorded' }
  const { cmd, args } = elevatedCommand('remove', store, { sha1: entry.sha1 })
  const r = await (deps.run ?? defaultRun)(cmd, args)
  if (r.code !== 0) return { ok: false, reason: wasCancelled(r.stderr) ? 'cancelled' : 'failed', error: r.stderr.trim() || undefined }
  ledger.remove(entry.sha1, store)
  return { ok: true, entry }
}
