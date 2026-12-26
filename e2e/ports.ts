// The ports one Playwright worker's RedLog asks for, so two workers on one
// machine never ask for the same port.
//
// The product's defaults are fixed: the local API on 6660 and the managed HTTP
// proxy on 6661. Under two workers, two apps asked for the same pair. The API
// falls back to a free port when its own is taken (core/api-server.ts), but the
// managed proxy does not: the second worker's mitmdump failed to bind.
//
// Each worker gets its own block, chosen by Playwright's parallel index, which
// stays the same when a worker is restarted after a failure. A spec that
// launches an app of its own runs in the same worker as the shared app
// (e2e/fixtures.ts), so the two ask for the same API port: the second falls
// back to a free one, and every spec reads the real port from `~/.redlog/api-port`.
// The proxy port cannot be shared that way, and does not need to be:
// `resetShared` stops the shared app's proxy before and after every test.
//
// The blocks sit below every OS's ephemeral range (Linux starts at 32768,
// macOS and Windows at 49152), so a port the OS hands out for `listen(0)` or
// an outgoing connection is never one of them.

export interface WorkerPorts {
  /** Written to `~/.redlog/api-prefs.json` in the worker's temp HOME. */
  api: number
  /** The open project's `httpCapture.port` (useWorkerProxyPort in e2e/helpers.ts). */
  proxy: number
}

const BASE = 20_000
const BLOCK = 10
/** More workers than any runner here has cores for. */
export const MAX_E2E_WORKERS = 64

/** The ports of the worker with this parallel index (default: this process's). */
export function workerPorts(parallelIndex: number = Number(process.env.TEST_PARALLEL_INDEX ?? 0)): WorkerPorts {
  if (!Number.isInteger(parallelIndex) || parallelIndex < 0 || parallelIndex >= MAX_E2E_WORKERS) {
    throw new Error(`no e2e ports for parallel index ${parallelIndex}: expected a whole number from 0 to ${MAX_E2E_WORKERS - 1}`)
  }
  const api = BASE + parallelIndex * BLOCK
  return { api, proxy: api + 1 }
}
