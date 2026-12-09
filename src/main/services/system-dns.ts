import { Resolver } from 'dns'
import { isIPv4 } from 'net'
import { networkInterfaces } from 'os'

/** An IPv4 entry of `Resolver.getServers()`, which may carry a port (`ip:port`). */
function ipv4Of(entry: string): string | null {
  if (isIPv4(entry)) return entry
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(entry)
  return m && isIPv4(m[1]) ? m[1] : null
}

/** 169.254.0.0/16 and fe80::/10: what an interface gives itself when nothing answers it. */
function isLinkLocal(address: string): boolean {
  return address.startsWith('169.254.') || /^fe[89ab][0-9a-f]:/i.test(address)
}

/**
 * Whether some interface has an address a network gave it. A disconnected
 * Windows adapter keeps a 169.254 or fe80 address, so those do not count.
 */
function someInterfaceIsUp(): boolean {
  for (const addrs of Object.values(networkInterfaces())) {
    if (addrs?.some((a) => !a.internal && a.address && !isLinkLocal(a.address))) return true
  }
  return false
}

/**
 * The system's IPv4 DNS resolvers, sorted and deduplicated, read in-process
 * (no child process). `null` when they could not be read: that is not a reading.
 *
 * A NEW `Resolver` on every call is the whole shape of this function. Its c-ares
 * channel reads the system configuration when the channel is created, so a fresh
 * instance reflects the resolvers as they are now. The process-wide default
 * (`dns.getServers()`) is initialised once and never refreshed; it would keep
 * answering with the resolvers from when the app started.
 *
 * IPv4 only, because the Windows reading this replaced asked PowerShell for
 * `-AddressFamily IPv4`.
 *
 * When the system has no resolver configured c-ares falls back to 127.0.0.1. A
 * lone 127.0.0.1 while no non-internal interface has an address beyond a
 * link-local one is that fallback: the machine is offline and has no resolvers,
 * so the answer is `[]`.
 * A lone 127.0.0.1 while an interface is up is a real local resolver
 * (dnscrypt-proxy and the like) and is returned as it is.
 */
export function readSystemResolvers(): string[] | null {
  try {
    const servers = new Resolver().getServers()
    const v4 = Array.from(new Set(servers.map(ipv4Of).filter((s): s is string => s !== null))).sort()
    if (v4.length === 1 && v4[0] === '127.0.0.1' && !someInterfaceIsUp()) return []
    return v4
  } catch {
    return null
  }
}
