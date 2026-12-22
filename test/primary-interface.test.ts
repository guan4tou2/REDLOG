import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import os, { type NetworkInterfaceInfo } from 'os'
import type { RouteScript } from './helpers/route-probe'

// readPrimaryInterface (src/main/services/primary-interface.ts): which adapter
// is "this machine's", for the internal IP, for the network named beside it
// (`adapter`, read by network-info.ts) and for the MAC the OPSEC monitor
// watches.
//
// The fault this pins: both took the first interface the system listed. On a
// Windows laptop with Tailscale and a WireGuard tunnel installed that was the
// Tailscale address, while the default route left over Wi-Fi, and the MAC came
// from an unplugged USB adapter holding a 169.254 address.
//
// The interface list is scripted through a spy on `os`, and the kernel's answer
// about the route through the dgram double. One case at the end takes the
// double away and asks the real kernel.

const route = vi.hoisted((): RouteScript & { real: boolean } => ({ routed: null, mode: 'answer', sockets: 0, open: 0, sends: 0, real: false }))
vi.mock('dgram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('dgram')>()
  const double = (await import('./helpers/route-probe')).dgramDouble(route) as { createSocket: () => unknown }
  const createSocket = (...args: Parameters<typeof actual.createSocket>): unknown =>
    route.real ? actual.createSocket(...args) : double.createSocket()
  return { default: { createSocket }, createSocket }
})

import { readPrimaryInterface } from '../src/main/services/primary-interface'
import { resetRoute } from './helpers/route-probe'

const NO_MAC = '00:00:00:00:00:00'
const v4 = (address: string, mac: string): NetworkInterfaceInfo[] =>
  [{ address, family: 'IPv4', internal: false, mac, netmask: '255.255.255.0', cidr: `${address}/24` }]
const v6 = (address: string, mac: string): NetworkInterfaceInfo[] =>
  [{ address, family: 'IPv6', internal: false, mac, netmask: 'ffff:ffff:ffff:ffff::', cidr: `${address}/64`, scopeid: 0 }]
const loopback: NetworkInterfaceInfo[] =
  [{ address: '127.0.0.1', family: 'IPv4', internal: true, mac: NO_MAC, netmask: '255.0.0.0', cidr: '127.0.0.1/8' }]

const TAILSCALE = '100.64.0.5'
const WIREGUARD = '10.8.0.2'
const WIFI = '192.168.1.20'
const WIFI_MAC = '02:00:00:00:00:20'
const USB_MAC = '02:00:00:00:00:07'
const VMNET_MAC = '00:50:56:c0:00:01'

/** The laptop from the report, in the order Windows lists its adapters: two
 *  tunnels first, an unplugged USB adapter, a hypervisor's host adapter, and
 *  only then the Wi-Fi the machine is actually on. */
const laptop = (): NodeJS.Dict<NetworkInterfaceInfo[]> => ({
  Tailscale: v4(TAILSCALE, NO_MAC),
  wt0: v4(WIREGUARD, NO_MAC),
  '乙太網路 7': v4('169.254.27.166', USB_MAC),
  'VMware Network Adapter VMnet1': v4('192.168.19.1', VMNET_MAC),
  'Wi-Fi': v4(WIFI, WIFI_MAC),
  'Loopback Pseudo-Interface 1': loopback,
  'vEthernet (nat)': v4('172.18.112.1', '00:15:5d:00:00:01')
})

let ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>

beforeEach(() => {
  resetRoute(route)
  route.real = false
  ifaces = laptop()
  vi.spyOn(os, 'networkInterfaces').mockImplementation(() => ifaces)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the interface the default route leaves through', () => {
  it('is the Wi-Fi the machine is on, not the tunnel listed first', async () => {
    route.routed = WIFI
    expect(await readPrimaryInterface()).toEqual({ address: WIFI, mac: WIFI_MAC, adapter: 'Wi-Fi', tunnel: null })
  })

  it('is the tunnel when everything is routed into it, and the MAC stays a hardware one', async () => {
    route.routed = WIREGUARD
    expect(await readPrimaryInterface()).toEqual({ address: WIREGUARD, mac: WIFI_MAC, adapter: 'Wi-Fi', tunnel: 'wt0' })
  })

  it('is whichever adapter the kernel names, wherever it sits in the list', async () => {
    ifaces = { Ethernet: v4('192.168.1.11', '02:00:00:00:00:11'), ...laptop() }
    route.routed = WIFI
    expect(await readPrimaryInterface()).toEqual({ address: WIFI, mac: WIFI_MAC, adapter: 'Wi-Fi', tunnel: null })
  })

  it('an address the interface list does not carry is not an answer', async () => {
    route.routed = '198.51.100.77'
    expect(await readPrimaryInterface()).toEqual({ address: WIFI, mac: WIFI_MAC, adapter: 'Wi-Fi', tunnel: null })
  })
})

describe('with no route to ask about', () => {
  it('an adapter on a network comes before a tunnel, a virtual adapter and a link-local one', async () => {
    expect(await readPrimaryInterface()).toEqual({ address: WIFI, mac: WIFI_MAC, adapter: 'Wi-Fi', tunnel: null })
  })

  it('a tunnel comes before a hypervisor adapter; the MAC is the first hardware one', async () => {
    const { 'Wi-Fi': _gone, ...rest } = laptop()
    ifaces = rest
    expect(await readPrimaryInterface()).toEqual({ address: TAILSCALE, mac: VMNET_MAC, adapter: 'VMware Network Adapter VMnet1', tunnel: 'Tailscale' })
  })

  it('a hypervisor adapter is still an address when it is the only one', async () => {
    ifaces = { 'VMware Network Adapter VMnet1': v4('192.168.19.1', VMNET_MAC), lo: loopback }
    expect(await readPrimaryInterface()).toEqual({ address: '192.168.19.1', mac: VMNET_MAC, adapter: 'VMware Network Adapter VMnet1', tunnel: null })
  })

  it('a link-local address is never the internal IP; its MAC is the last resort', async () => {
    ifaces = { '乙太網路 7': v4('169.254.27.166', USB_MAC), lo: loopback }
    expect(await readPrimaryInterface()).toEqual({ address: null, mac: USB_MAC, adapter: '乙太網路 7', tunnel: null })
  })

  it('an IPv6 address stands in when no interface has an IPv4 one, and its adapter is the one named', async () => {
    ifaces = { eth0: [...v6('fe80::1', '02:00:00:00:00:30'), ...v6('2001:db8::30', '02:00:00:00:00:30')], lo: loopback }
    expect(await readPrimaryInterface()).toEqual({ address: '2001:db8::30', mac: '02:00:00:00:00:30', adapter: 'eth0', tunnel: null })
  })

  it('nothing up is nothing: no address and no MAC', async () => {
    ifaces = { lo: loopback }
    expect(await readPrimaryInterface()).toEqual({ address: null, mac: null, adapter: null, tunnel: null })
  })
})

describe('asking the kernel', () => {
  it('sends nothing and closes its socket, every time', async () => {
    route.routed = WIFI
    for (let i = 0; i < 5; i++) await readPrimaryInterface()
    expect(route).toMatchObject({ sockets: 5, open: 0, sends: 0 })
  })

  it('a connect that never answers is given a second, then the list decides', async () => {
    vi.useFakeTimers()
    route.mode = 'hang'
    let reading: unknown = 'pending'
    void readPrimaryInterface().then((r) => { reading = r })
    await vi.advanceTimersByTimeAsync(999)
    expect(reading).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    expect(reading).toEqual({ address: WIFI, mac: WIFI_MAC, adapter: 'Wi-Fi', tunnel: null })
    expect(route.open).toBe(0)
  })

  it('a socket error is "no route", not a failure', async () => {
    route.mode = 'error'
    expect(await readPrimaryInterface()).toEqual({ address: WIFI, mac: WIFI_MAC, adapter: 'Wi-Fi', tunnel: null })
    expect(route.open).toBe(0)
  })

  it('so is a machine that will not open a socket at all', async () => {
    route.mode = 'throw'
    expect(await readPrimaryInterface()).toEqual({ address: WIFI, mac: WIFI_MAC, adapter: 'Wi-Fi', tunnel: null })
  })

  it('an interface list that cannot be read is thrown to the caller', async () => {
    vi.spyOn(os, 'networkInterfaces').mockImplementation(() => { throw new Error('uv_interface_addresses failed') })
    await expect(readPrimaryInterface()).rejects.toThrow('uv_interface_addresses failed')
    expect(route.open).toBe(0)
  })

  it('the real kernel answers with an address this machine has, or with none', async () => {
    route.real = true
    vi.restoreAllMocks()
    const own = Object.values(os.networkInterfaces()).flat()
      .filter((a): a is NetworkInterfaceInfo => Boolean(a) && !a!.internal)
    const { address, mac, adapter } = await readPrimaryInterface()
    if (address !== null) {
      expect(own.map((a) => a.address)).toContain(address)
      expect(address.startsWith('169.254.')).toBe(false)
    }
    if (mac !== null) {
      expect(own.map((a) => a.mac)).toContain(mac)
      expect(mac).not.toBe(NO_MAC)
      expect(os.networkInterfaces()[adapter ?? '']?.some((a) => a.mac === mac), 'the adapter named owns the MAC').toBe(true)
    } else expect(adapter).toBeNull()
  })
})
