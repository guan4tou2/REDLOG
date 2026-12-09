import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import { readSystemResolvers } from '../src/main/services/system-dns'

// No mocks. On a real Windows machine the in-process reading must agree with the
// PowerShell one it replaced (#39): this is the only evidence that it does.
// Skips on Linux and macOS, which test/skip-baseline.json records.

describe('readSystemResolvers on Windows', () => {
  it.skipIf(process.platform !== 'win32')('is non-empty and every entry is one PowerShell reports for IPv4', () => {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-DnsClientServerAddress -AddressFamily IPv4 | ForEach-Object { $_.ServerAddresses }) -join [char]10'],
      { timeout: 30_000, encoding: 'utf8', windowsHide: true }
    )
    const powershell = Array.from(new Set(out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))).sort()
    const read = readSystemResolvers()
    const both = `readSystemResolvers(): ${JSON.stringify(read)}\nPowerShell Get-DnsClientServerAddress -AddressFamily IPv4: ${JSON.stringify(powershell)}`
    expect(read, both).not.toBeNull()
    expect((read as string[]).length, both).toBeGreaterThan(0)
    for (const s of read as string[]) expect(powershell, both).toContain(s)
  })
})
