// The one request the Burp / Caido chain check sends (#176): a plain HTTP
// proxy request for the #220 verification URL, to a listener on this machine.
// What it answers is reported as it is; the verdict is the addon's report.

import http from 'node:http'
import { VERIFY_HOST, verifyUrl } from '../../core/http-verify'
import type { ChainListener, ChainSend } from '../../core/upstream-chain'

const TIMEOUT_MS = 8_000

export function sendThroughListener(listener: ChainListener, nonce: string): Promise<ChainSend> {
  return new Promise((resolve) => {
    let done = false
    const finish = (r: ChainSend): void => { if (!done) { done = true; resolve(r) } }
    const req = http.request({
      host: listener.host,
      port: listener.port,
      method: 'GET',
      // Absolute form: this is a request to a proxy.
      path: verifyUrl('http', nonce),
      headers: { Host: VERIFY_HOST, 'User-Agent': 'RedLog-chain-check', Connection: 'close' },
      timeout: TIMEOUT_MS
    }, (res) => {
      res.resume()
      finish({ kind: 'answered', status: res.statusCode ?? 0 })
    })
    req.on('timeout', () => { req.destroy(); finish({ kind: 'timeout' }) })
    req.on('error', (e: NodeJS.ErrnoException) => {
      finish(e.code === 'ECONNREFUSED' ? { kind: 'refused' } : { kind: 'error', detail: e.code ?? e.message })
    })
    req.end()
  })
}
