// Path B (the operator's own browser): put RedLog's capture CA in the
// machine's trust store, and take it out again, on the operator's explicit
// confirmation. macOS and Windows only.
//
// - macOS: the System keychain, trusted for SSL only (`-p ssl`), behind the
//   OS administrator prompt. The login keychain is never named.
// - Windows: CurrentUser\Root. Per user, no elevation, and Windows shows its
//   own confirmation with the thumbprint. The same store the manual untrust
//   command (`certutil -delstore -user Root`) names.
// - The certificate is one certificate, re-encoded by Node from the file
//   (`X509Certificate#toString`), and carried inside the step that installs
//   it, so a file swapped or appended to while a prompt is open cannot be
//   what is trusted. On macOS the root shell writes a root-owned mktemp
//   copy, checks its SHA-1 against the one the operator confirmed, and adds
//   that copy. On Windows the certificate is built in memory, checked by
//   thumbprint and added to the store object, with no file at all.
// - After an install, the store is read back by SHA-1 and must hold exactly
//   the certificate RedLog sent. Only then is it recorded. A read that fails
//   (non-zero exit) is not the same as one that lists nothing: the install
//   is then recorded as unconfirmed, so Remove can still take it out.
// - A removal never takes a failed read for "already gone": it leaves the
//   record alone and reports the failure.
// - The subject check (CN and O mitmproxy) is a name check. Whoever can
//   write ~/.mitmproxy also holds mitmproxy's CA key, and can mint a
//   certificate under any name; that is outside what RedLog can check. What
//   RedLog does check is that the certificate trusted is the one the operator
//   confirmed by SHA-1, and that Remove takes out only that one.
// - A removal reads the certificate back by SHA-1 first and goes ahead only
//   when it is the one recorded at install (same DER, a mitmproxy subject).
// - The ledger lives under userData, written atomically. A refused or
//   cancelled prompt, or any failure, records nothing.
//
// Everything that touches the OS goes through `run`, which tests replace.

import { spawn } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mitmproxyCaPath } from '../../core/hooks-manager'

export type CaStore = 'macos-system' | 'windows-currentuser-root'

export interface CaInstallEntry {
  sha1: string
  store: CaStore
  at: number
  by: 'redlog'
  /** The certificate as installed, PEM: what a removal compares the store against. */
  pem: string
  /** The install step reported success, but the store could not be read
   *  back to confirm it. Recorded so that Remove can still try, with its own
   *  checks; the operator is told to check the store. */
  unconfirmed?: true
}

export type CaInstallFailure = 'unsupported' | 'no-ca' | 'not-redlog' | 'changed' | 'cancelled' | 'failed' | 'not-recorded' | 'mismatch'
export type CaInstallResult = { ok: true; entry: CaInstallEntry } | { ok: false; reason: CaInstallFailure; error?: string }

export interface RunResult { code: number | null; stdout: string; stderr: string }
export type Run = (cmd: string, args: string[]) => Promise<RunResult>

/** One certificate, as Node reads it. */
export interface CaCert { pem: string; der: string; sha1: string; subject: string }

const SYSTEM_KEYCHAIN = '/Library/Keychains/System.keychain'
const SHA1 = /^[0-9A-F]{40}$/
/** The exit code the install step uses when its copy is not the confirmed
 *  certificate. `security`, `osascript` and PowerShell never exit with it. */
export const EXIT_CHANGED = 87

export const isSha1 = (v: unknown): v is string => typeof v === 'string' && SHA1.test(v.toUpperCase())

export function storeFor(platform: NodeJS.Platform): CaStore | null {
  return platform === 'darwin' ? 'macos-system' : platform === 'win32' ? 'windows-currentuser-root' : null
}

/** The first certificate of a PEM, re-encoded: exactly one certificate. */
export function parseCert(pem: string | Buffer): CaCert | null {
  try {
    const c = new X509Certificate(pem)
    return { pem: c.toString(), der: c.raw.toString('base64'), sha1: c.fingerprint.replace(/:/g, '').toUpperCase(), subject: c.subject }
  } catch { return null }
}

export function readCaCert(path: string = mitmproxyCaPath()): CaCert | null {
  try { return parseCert(readFileSync(path)) } catch { return null }
}

/** mitmproxy names its CA `CN=mitmproxy, O=mitmproxy`. */
export const isRedLogCa = (c: CaCert): boolean => /(^|\n)CN=mitmproxy(\n|$)/.test(c.subject) && /(^|\n)O=mitmproxy(\n|$)/.test(c.subject)

/** AppleScript string literal. */
const asQuote = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
/** PowerShell single-quoted string. */
export const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`

/** The step that installs, as the OS runs it. Exported so the exact text is
 *  tested. */
export function installCommand(store: CaStore, cert: CaCert): { cmd: string; args: string[] } {
  if (!SHA1.test(cert.sha1)) throw new Error('not a SHA-1 fingerprint')
  if (store === 'macos-system') {
    // In the root shell: a root-owned private copy, its SHA-1 against the
    // confirmed one, then that copy and nothing else is trusted, for SSL.
    const b64 = Buffer.from(cert.pem).toString('base64')
    const shell = [
      't=$(/usr/bin/mktemp /tmp/redlog-ca.XXXXXX) || exit 1',
      `/bin/echo ${b64} | /usr/bin/base64 -D > "$t" || { /bin/rm -f "$t"; exit 1; }`,
      `fp=$(/usr/bin/openssl x509 -in "$t" -noout -fingerprint -sha1 | /usr/bin/sed 's/^.*=//' | /usr/bin/tr -d ':' | /usr/bin/tr 'a-f' 'A-F')`,
      `if [ "$fp" != "${cert.sha1}" ] || [ "$(/usr/bin/grep -c 'BEGIN CERTIFICATE' "$t")" != 1 ]; then /bin/rm -f "$t"; exit ${EXIT_CHANGED}; fi`,
      `/usr/bin/security add-trusted-cert -d -r trustRoot -p ssl -k ${SYSTEM_KEYCHAIN} "$t"; rc=$?`,
      '/bin/rm -f "$t"; exit $rc'
    ].join('; ')
    const prompt = `RedLog wants to trust its capture certificate (SHA-1 ${cert.sha1}) for SSL in the System keychain`
    return { cmd: '/usr/bin/osascript', args: ['-e', `do shell script ${asQuote(shell)} with prompt ${asQuote(prompt)} with administrator privileges`] }
  }
  // CurrentUser\Root: no elevation. The certificate is built in memory from
  // the DER carried in the script, checked by thumbprint, and added to the
  // store object: no file on disk at any point, so there is no copy to swap
  // and no path to quote.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList (,[Convert]::FromBase64String(${psQuote(cert.der)}))`,
    `if ($c.Thumbprint -ne ${psQuote(cert.sha1)}) { exit ${EXIT_CHANGED} }`,
    "$s = New-Object System.Security.Cryptography.X509Certificates.X509Store -ArgumentList 'Root', 'CurrentUser'",
    "$s.Open('ReadWrite')",
    'try { $s.Add($c) } finally { $s.Close() }',
    'exit 0'
  ].join('\n')
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
}

/** Read the store by SHA-1: prints the certificate (PEM on macOS, base64
 *  DER on Windows), or nothing. Needs no privileges. */
export function readBackCommand(store: CaStore, sha1: string): { cmd: string; args: string[] } {
  if (!SHA1.test(sha1)) throw new Error('not a SHA-1 fingerprint')
  if (store === 'macos-system') return { cmd: '/usr/bin/security', args: ['find-certificate', '-a', '-Z', '-p', SYSTEM_KEYCHAIN] }
  const script = `$c = Get-Item -LiteralPath ${psQuote(`Cert:\\CurrentUser\\Root\\${sha1}`)} -ErrorAction SilentlyContinue; if ($c) { [Convert]::ToBase64String($c.RawData) }`
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
}

/** The certificate with this SHA-1 in `security find-certificate -Z -p`
 *  output, or in the Windows read-back's base64. */
export function parseReadBack(store: CaStore, sha1: string, stdout: string): CaCert | null {
  if (store === 'windows-currentuser-root') {
    const b64 = stdout.trim()
    if (!b64) return null
    const c = parseCert(`-----BEGIN CERTIFICATE-----\n${b64.match(/.{1,64}/g)?.join('\n')}\n-----END CERTIFICATE-----\n`)
    return c && c.sha1 === sha1 ? c : null
  }
  // Every PEM in the listing, by its own SHA-1 as Node computes it: the
  // hash lines `security` prints beside them are not trusted for the match.
  for (const pem of stdout.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []) {
    const c = parseCert(pem)
    if (c && c.sha1 === sha1) return c
  }
  return null
}

export function removeCommand(store: CaStore, entry: { sha1: string; pem: string }): { cmd: string; args: string[] } {
  if (!SHA1.test(entry.sha1)) throw new Error('not a SHA-1 fingerprint')
  if (store === 'macos-system') {
    const b64 = Buffer.from(entry.pem).toString('base64')
    const shell = [
      't=$(/usr/bin/mktemp /tmp/redlog-ca.XXXXXX) || exit 1',
      `/bin/echo ${b64} | /usr/bin/base64 -D > "$t" || { /bin/rm -f "$t"; exit 1; }`,
      '/usr/bin/security remove-trusted-cert -d "$t"',
      `/usr/bin/security delete-certificate -Z ${entry.sha1} ${SYSTEM_KEYCHAIN}; rc=$?`,
      '/bin/rm -f "$t"; exit $rc'
    ].join('; ')
    const prompt = `RedLog wants to remove its capture certificate (SHA-1 ${entry.sha1}) from the System keychain`
    return { cmd: '/usr/bin/osascript', args: ['-e', `do shell script ${asQuote(shell)} with prompt ${asQuote(prompt)} with administrator privileges`] }
  }
  const script = `$ErrorActionPreference = 'Stop'; Remove-Item -LiteralPath ${psQuote(`Cert:\\CurrentUser\\Root\\${entry.sha1}`)}`
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] }
}

/** The prompt was dismissed rather than failed: osascript says -128, and
 *  Windows says the operation was canceled. */
export function wasCancelled(stderr: string): boolean {
  return /\(-128\)|User canceled|canceled by the user|cancelled by the user/i.test(stderr)
}

/** Asynchronous: a prompt can stay open for minutes, and the main process
 *  must not stop while it does. */
export const defaultRun: Run = (cmd, args) => new Promise((resolve) => {
  let stdout = ''
  let stderr = ''
  const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout?.setEncoding('utf8').on('data', (d: string) => { stdout += d })
  child.stderr?.setEncoding('utf8').on('data', (d: string) => { stderr += d })
  child.on('error', (e) => resolve({ code: null, stdout, stderr: stderr + String(e) }))
  child.on('close', (code) => resolve({ code, stdout, stderr }))
})

export class CaInstallLedger {
  private readonly file: string
  constructor(userDataDir: string) { this.file = join(userDataDir, 'host-changes', 'ca-installs.json') }

  list(): CaInstallEntry[] {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')) as { entries?: unknown }
      if (!Array.isArray(v.entries)) return []
      return v.entries.filter((e): e is CaInstallEntry => {
        const x = e as Partial<CaInstallEntry> | null
        return !!x && typeof x.sha1 === 'string' && SHA1.test(x.sha1) && typeof x.at === 'number' && typeof x.pem === 'string'
          && (x.store === 'macos-system' || x.store === 'windows-currentuser-root')
          && (x.unconfirmed === undefined || x.unconfirmed === true)
      })
    } catch { return [] }
  }

  find(sha1: string, store: CaStore): CaInstallEntry | null {
    return this.list().find((e) => e.sha1 === sha1 && e.store === store) ?? null
  }

  private write(entries: CaInstallEntry[]): void {
    mkdirSync(join(this.file, '..'), { recursive: true })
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
  readCa?: () => CaCert | null
  now?: () => number
}

const failure = (r: RunResult): CaInstallResult =>
  ({ ok: false, reason: wasCancelled(r.stderr) ? 'cancelled' : 'failed', error: r.stderr.trim() || undefined })

/** What the store holds under this SHA-1. A read that exits 0 and lists no
 *  match is `absent`; one that exits otherwise is `unreadable`, which says
 *  nothing about the store and must never be taken for `absent`. */
type ReadBack = { state: 'found'; cert: CaCert } | { state: 'absent' } | { state: 'unreadable'; error: string }

async function readBack(store: CaStore, sha1: string, run: Run): Promise<ReadBack> {
  const { cmd, args } = readBackCommand(store, sha1)
  const r = await run(cmd, args)
  if (r.code !== 0) return { state: 'unreadable', error: r.stderr.trim() || `exit ${r.code}` }
  const cert = parseReadBack(store, sha1, r.stdout)
  return cert ? { state: 'found', cert } : { state: 'absent' }
}

/** Install the CA the operator confirmed, by its fingerprint. */
export async function installSystemCa(ledger: CaInstallLedger, confirmedSha1: string, deps: InstallerDeps = {}): Promise<CaInstallResult> {
  const store = storeFor(deps.platform ?? process.platform)
  if (!store) return { ok: false, reason: 'unsupported' }
  if (!isSha1(confirmedSha1)) return { ok: false, reason: 'changed' }
  const cert = (deps.readCa ?? readCaCert)()
  if (!cert) return { ok: false, reason: 'no-ca' }
  if (!isRedLogCa(cert)) return { ok: false, reason: 'not-redlog' }
  if (cert.sha1 !== confirmedSha1.toUpperCase()) return { ok: false, reason: 'changed' }
  const run = deps.run ?? defaultRun
  const { cmd, args } = installCommand(store, cert)
  const r = await run(cmd, args)
  if (r.code === EXIT_CHANGED) return { ok: false, reason: 'changed' }
  if (r.code !== 0) return failure(r)
  const back = await readBack(store, cert.sha1, run)
  if (back.state === 'absent') return { ok: false, reason: 'failed', error: 'the store does not hold the certificate after the install' }
  if (back.state === 'found' && back.cert.der !== cert.der) return { ok: false, reason: 'failed', error: 'the store holds a different certificate under this SHA-1' }
  // The install step said it worked but the store could not be read: record
  // it, marked unconfirmed. A certificate that may be trusted and is not
  // recorded could never be removed from RedLog; Remove makes its own checks.
  const entry: CaInstallEntry = { sha1: cert.sha1, store, at: (deps.now ?? Date.now)(), by: 'redlog', pem: cert.pem, ...(back.state === 'unreadable' ? { unconfirmed: true as const } : {}) }
  ledger.add(entry)
  return { ok: true, entry }
}

/** Remove exactly the certificate the ledger recorded, once the store shows
 *  it is that certificate. Not one in the ledger is refused: RedLog only
 *  takes out what it put in. */
export async function removeSystemCa(ledger: CaInstallLedger, sha1: string, deps: InstallerDeps = {}): Promise<CaInstallResult> {
  const store = storeFor(deps.platform ?? process.platform)
  if (!store) return { ok: false, reason: 'unsupported' }
  if (!isSha1(sha1)) return { ok: false, reason: 'not-recorded' }
  const entry = ledger.find(sha1.toUpperCase(), store)
  if (!entry) return { ok: false, reason: 'not-recorded' }
  const recorded = parseCert(entry.pem)
  const run = deps.run ?? defaultRun
  const inStore = await readBack(store, entry.sha1, run)
  // A read that failed says nothing: the certificate may still be trusted,
  // so the entry stays and nothing privileged runs.
  if (inStore.state === 'unreadable') return { ok: false, reason: 'failed', error: `could not read the store: ${inStore.error}` }
  // Already gone (removed by hand): nothing to run, and nothing left to record.
  if (inStore.state === 'absent') { ledger.remove(entry.sha1, store); return { ok: true, entry } }
  if (!recorded || inStore.cert.der !== recorded.der || !isRedLogCa(inStore.cert)) return { ok: false, reason: 'mismatch' }
  const { cmd, args } = removeCommand(store, entry)
  const r = await run(cmd, args)
  if (r.code !== 0) return failure(r)
  const after = await readBack(store, entry.sha1, run)
  if (after.state === 'found') return { ok: false, reason: 'failed', error: 'the store still holds the certificate' }
  if (after.state === 'unreadable') return { ok: false, reason: 'failed', error: `removed, but could not read the store to confirm: ${after.error}` }
  ledger.remove(entry.sha1, store)
  return { ok: true, entry }
}
