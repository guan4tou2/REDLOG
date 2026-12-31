import { describe, expect, it, vi } from 'vitest'
import { MAX_E2E_WORKERS, workerPorts } from '../e2e/ports'
import { DEFAULT_API_PORT } from '../src/core/api-prefs'
import { DEFAULT_CONFIG } from '../src/core/config'
import { DEFAULT_BROWSER } from '../src/core/browser-defaults'
import { UPSTREAM_PORT } from '../src/core/environment-scan'

// e2e/ports.ts: the ports each Playwright worker's RedLog asks for. Two
// workers that asked for the same port would fight over it, so no port may be
// handed to two workers, or twice to one.

const all = Array.from({ length: MAX_E2E_WORKERS }, (_, i) => workerPorts(i))

describe('e2e worker ports', () => {
  it('gives every worker an API port and a proxy port no other worker gets', () => {
    const ports = all.flatMap((p) => [p.api, p.proxy])
    expect(ports).toHaveLength(MAX_E2E_WORKERS * 2)
    expect(new Set(ports).size).toBe(ports.length)
  })

  it('stays clear of the ports the product and the specs use as they are', () => {
    // The API and managed-proxy defaults, the environment scan's upstream
    // proxy, and the remote-debugging default a browser may already hold.
    const fixed = [DEFAULT_API_PORT, DEFAULT_CONFIG.httpCapture.port, UPSTREAM_PORT, DEFAULT_BROWSER.cdpPort]
    for (const p of all) {
      expect(fixed).not.toContain(p.api)
      expect(fixed).not.toContain(p.proxy)
    }
  })

  it('stays below every OS ephemeral range, so listen(0) never hands one out', () => {
    // Linux starts its ephemeral range at 32768; macOS and Windows at 49152.
    // 1024 and up: an unprivileged process may bind it, as the API requires.
    for (const p of all) {
      for (const port of [p.api, p.proxy]) {
        expect(port).toBeGreaterThanOrEqual(1024)
        expect(port).toBeLessThan(32768)
      }
    }
  })

  it('gives a restarted worker the ports it had', () => {
    expect(workerPorts(1)).toEqual(workerPorts(1))
  })

  it("reads this process's parallel index when none is given", () => {
    vi.stubEnv('TEST_PARALLEL_INDEX', '3')
    try {
      expect(workerPorts()).toEqual(workerPorts(3))
    } finally {
      vi.unstubAllEnvs()
    }
    vi.stubEnv('TEST_PARALLEL_INDEX', undefined as unknown as string)
    try {
      expect(workerPorts()).toEqual(workerPorts(0))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('refuses an index it has no ports for', () => {
    for (const bad of [-1, 1.5, Number.NaN, MAX_E2E_WORKERS]) expect(() => workerPorts(bad)).toThrow(/no e2e ports/)
  })
})
