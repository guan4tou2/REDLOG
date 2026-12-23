import type { LaunchResult } from './browser-launcher'

// #109: a capture browser that was started is not yet one RedLog can read.
// Chrome and Edge on the operator's own profile open the pipe and then never
// answer on it, and a browser that is already open takes the hand-off and
// lets the new process exit within ~0.1 s. Either way the launch call itself
// had returned `ok`. The browser's first answer on the pipe is what says which
// of the three it is.

/** Measured replies take 0.35-1.1 s; a slow cold start can take longer, and a
 *  timeout that is too short reports a working browser as unrecorded. */
export const FIRST_RESPONSE_TIMEOUT_MS = 10_000

/** The launcher's protocol pipe, restated so this module does not import the
 *  capture-browser connector. */
export interface FirstResponsePipe {
  input: NodeJS.WritableStream
  output: NodeJS.ReadableStream
}

export interface SettleDeps {
  /** Subscribe to the browser's exit; returns the unsubscribe. */
  onExit: (cb: () => void) => () => void
  timeoutMs?: number
}

const PROBE_ID = 1

/**
 * Settle a launch that `launchBrowser` accepted. Resolves once, on the first of:
 *  - a reply to `Browser.getVersion`: `transport: 'pipe'` with the product;
 *  - `timeoutMs` without one: still started, `transport: 'none'`, `unrecorded`;
 *  - the browser ending first: `ok: false`.
 * No pipe at all means the operator turned it off (`cdpPort` 0): `none` with
 * reason `disabled`, which is their choice and needs no warning.
 * Whatever settles it, the timer, the listeners and the exit subscription are
 * gone, so a late answer or a late exit changes nothing.
 */
export function settleLaunch(result: LaunchResult, pipe: FirstResponsePipe | null, deps: SettleDeps): Promise<LaunchResult> {
  if (!result.ok) return Promise.resolve(result)
  if (!pipe) return Promise.resolve({ ...result, transport: 'none', reason: 'disabled' })

  return new Promise((resolve) => {
    let settled = false
    let buffer = Buffer.alloc(0)
    let timer: ReturnType<typeof setTimeout> | undefined
    let unsubscribe: (() => void) | undefined

    const finish = (outcome: LaunchResult): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      pipe.output.removeListener('data', onData)
      unsubscribe?.()
      resolve(outcome)
    }

    const onData = (chunk: Buffer | string): void => {
      buffer = Buffer.concat([buffer, typeof chunk === 'string' ? Buffer.from(chunk) : chunk])
      let end: number
      while ((end = buffer.indexOf(0)) >= 0) {
        const raw = buffer.subarray(0, end).toString('utf8')
        buffer = buffer.subarray(end + 1)
        let msg: { id?: unknown; result?: { product?: unknown } }
        try { msg = JSON.parse(raw) } catch { continue }
        if (msg.id !== PROBE_ID) continue
        const product = msg.result?.product
        finish({ ...result, transport: 'pipe', ...(typeof product === 'string' ? { product } : {}) })
        return
      }
    }

    // A write to a pipe the browser has closed is an 'error' event on the
    // stream, which nobody else listens for when the monitor never attaches.
    // Left unhandled it would end the main process.
    pipe.input.on('error', () => { /* the browser is gone; the exit settles it */ })
    pipe.output.on('data', onData)
    unsubscribe = deps.onExit(() => finish({
      ok: false,
      error: 'The browser ended before RedLog could read it. An already-open browser may have taken the launch.'
    }))
    timer = setTimeout(
      () => finish({ ...result, transport: 'none', reason: 'no_answer', unrecorded: true }),
      deps.timeoutMs ?? FIRST_RESPONSE_TIMEOUT_MS
    )
    try {
      pipe.input.write(JSON.stringify({ id: PROBE_ID, method: 'Browser.getVersion' }) + '\0')
    } catch { /* the exit or the timeout settles it */ }
  })
}
