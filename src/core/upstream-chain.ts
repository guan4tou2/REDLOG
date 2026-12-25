// Burp Suite or Caido in front of RedLog (#176, #131): the operator points
// their proxy's upstream at RedLog's managed listener, so what the browser
// sends through Burp and what Burp sends by itself (Repeater, Intruder, the
// scanner) both pass RedLog. The check sends one #220 verification request to
// the operator's Burp or Caido listener; only a report for that nonce from
// RedLog's own addon says the chain works. The verification host never
// resolves, so a Burp that goes direct instead cannot pass it.
//
// Pure, because the renderer reads the listener field with it too.

/** A listener on this machine. The check sends nothing anywhere else. */
export interface ChainListener { host: string; port: number }

export type ListenerRead = { ok: true; listener: ChainListener } | { ok: false; reason: 'format' | 'notLoopback' }

const LOOPBACK: readonly string[] = Object.freeze(['127.0.0.1', 'localhost', '::1'])

/** `127.0.0.1:8080`, `localhost:8080` or `[::1]:8080`. */
export function readChainListener(text: string): ListenerRead {
  const m = /^\s*(?:\[([^\]]+)\]|([^:\s]+)):(\d{1,5})\s*$/.exec(text)
  if (!m) return { ok: false, reason: 'format' }
  const host = (m[1] ?? m[2]).toLowerCase()
  const port = Number(m[3])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: 'format' }
  if (!LOOPBACK.includes(host)) return { ok: false, reason: 'notLoopback' }
  return { ok: true, listener: { host, port } }
}

/** What the listener did with the check. `answered` says only that something
 *  replied; whether it reached RedLog is the verification report's to say. */
export type ChainSend =
  | { kind: 'answered'; status: number }
  | { kind: 'refused' }
  | { kind: 'timeout' }
  | { kind: 'error'; detail: string }

export type ChainCheckResult =
  | { result: 'sent'; send: ChainSend }
  | { result: 'invalid'; reason: 'format' | 'notLoopback' | 'nonce' }
  /** RedLog's proxy is not running, so nothing can reach it */
  | { result: 'proxyStopped' }
  /** the address is RedLog's own listener: that is no chain */
  | { result: 'self' }
