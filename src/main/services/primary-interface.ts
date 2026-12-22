import os from 'os'
import dgram from 'dgram'

// Which interface is "this machine's" interface: the one the operating system
// sends through by default. The internal IP on the HUD and the IP card, the
// network named beside it, and the MAC the OPSEC monitor watches are all read
// from it.
//
// Both used to take the first interface `os.networkInterfaces()` listed. That
// order is the adapter order, not the routing order. On a Windows laptop with
// Tailscale and a WireGuard tunnel installed it reported the Tailscale address
// as the internal IP while every packet left over Wi-Fi, and watched the MAC of
// an unplugged USB4 adapter holding a 169.254 address.
//
// The route is asked of the kernel, not guessed from names: `connect()` on a UDP
// socket only records the peer and makes the kernel pick the route and the
// source address for it. Nothing is transmitted, so this is as quiet as reading
// the interface list and is safe under air-gap. It is the same call on all
// three platforms and starts no process.

export interface PrimaryInterface {
  /** The IPv4 address the system sends from by default. An IPv6 address only
   *  when no interface has a usable IPv4 one; `null` when there is neither. */
  address: string | null
  /** The hardware address of the adapter behind `address`. When that is a
   *  tunnel, which has none, the first adapter that does have one: a MAC is
   *  watched to see randomization, and a tunnel coming up is not that. */
  mac: string | null
  /** The system's name for the adapter `mac` belongs to: the physical link,
   *  which is what a network name (an SSID) is a property of. */
  adapter: string | null
  /** The system's name for the adapter `address` is read from, when that
   *  adapter is a tunnel: one with no hardware address. `null` when the address
   *  is the physical adapter's own. */
  tunnel: string | null
}

const NO_MAC = '00:00:00:00:00:00'
const VIRTUAL_RE = /vmware|virtualbox|vbox|hyper-v|docker|veth|br-|virbr/i
/** TEST-NET-1 (RFC 5737). No host has this address, and it is routed like any
 *  other public one, so the answer is the default route's. */
const ROUTE_PROBE_ADDRESS = '192.0.2.1'
const ROUTE_PROBE_PORT = 9
const ROUTE_PROBE_TIMEOUT_MS = 1000

/** The source address of the default route, or `null` when the machine has no
 *  route out or the question could not be asked. Never rejects and never
 *  outlives its timeout: both callers poll, and one that hung here would stop. */
function routedSourceAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    let socket: dgram.Socket | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let done = false
    const finish = (address: string | null): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      try { socket?.close() } catch { /* never opened, or closed already */ }
      resolve(address && address !== '0.0.0.0' ? address : null)
    }
    try {
      const s = socket = dgram.createSocket('udp4')
      s.on('error', () => finish(null))
      timer = setTimeout(() => finish(null), ROUTE_PROBE_TIMEOUT_MS)
      s.connect(ROUTE_PROBE_PORT, ROUTE_PROBE_ADDRESS, (err?: Error | null) => {
        if (err) return finish(null)
        try { finish(s.address().address) } catch { finish(null) }
      })
    } catch {
      finish(null)
    }
  })
}

interface Candidate { name: string; address: string; mac: string }

const hasMac = (c: Candidate): boolean => Boolean(c.mac) && c.mac !== NO_MAC

/** How good a guess an interface is when the route could not be asked. Lower is
 *  better; within a tier the system's own order decides.
 *    0  an adapter with a hardware address, on a network
 *    1  a tunnel (no hardware address)
 *    2  a hypervisor's or a container runtime's host-side adapter
 *    3  link-local: an adapter nothing answered. Never the address; its MAC is
 *       the last resort. */
function tier(c: Candidate): number {
  if (c.address.startsWith('169.254.')) return 3
  if (VIRTUAL_RE.test(c.name)) return 2
  return hasMac(c) ? 0 : 1
}

function best(candidates: Candidate[], accept: (c: Candidate, tier: number) => boolean): Candidate | undefined {
  for (let t = 0; t <= 3; t++) {
    const found = candidates.find((c) => tier(c) === t && accept(c, t))
    if (found) return found
  }
  return undefined
}

/** One reading of the primary interface. Throws only if the interface list
 *  itself cannot be read; each caller already treats that as "no reading". */
export async function readPrimaryInterface(): Promise<PrimaryInterface> {
  const routed = await routedSourceAddress()
  const v4: Candidate[] = []
  let v6: Candidate | undefined
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.internal || !a.address) continue
      if (a.family === 'IPv4') v4.push({ name, address: a.address, mac: a.mac })
      else if (a.family === 'IPv6' && !v6 && !a.address.startsWith('fe80')) v6 = { name, address: a.address, mac: a.mac }
    }
  }
  // Only an address the interface list also carries: that is what ties the
  // route to an adapter, and so to a MAC and a name.
  const onRoute = routed ? v4.find((c) => c.address === routed) : undefined
  const addressed = onRoute ?? best(v4, (_c, t) => t < 3)
  const hardware = addressed && hasMac(addressed) ? addressed
    : best(v4, hasMac) ?? (v6 && hasMac(v6) ? v6 : undefined)
  return {
    address: addressed?.address ?? v6?.address ?? null,
    mac: hardware?.mac ?? null,
    adapter: hardware?.name ?? null,
    tunnel: addressed && !hasMac(addressed) ? addressed.name : null
  }
}
