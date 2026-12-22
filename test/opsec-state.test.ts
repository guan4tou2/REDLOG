import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { NetworkInterfaceInfo } from 'os'
import type { RouteScript } from './helpers/route-probe'

// The OPSEC monitor (src/main/services/opsec-state.ts) against scripted probes
// and fake time. Two things are pinned here:
//
//   #885  A DNS probe that fails is not a reading. It used to come back as an
//         empty list, so a slow PowerShell was recorded as the resolvers
//         disappearing and returning.
//   #880  On Windows an interface's name is whatever the tunnel's config file
//         was called; the adapter description is what says it is a VPN.
//
//
// And one about which adapter's MAC is watched: the one the default route
// leaves through (src/main/services/primary-interface.ts), not the first one
// the system lists. The route is scripted through the dgram double; `routed`
// is null unless a test sets it, which is a machine with no route out.
//
// The platform is forced per test, so both branches run on every CI leg.

const h = vi.hoisted(() => ({
  /** What the DNS probe prints, or 'fail' for a non-zero exit / timeout. */
  dns: [] as string[] | 'fail',
  /** What Get-NetAdapter returns, or 'fail'. */
  adapters: [] as Array<{ name: string; description: string }> | 'fail',
  ifaces: {} as Record<string, Array<Partial<NetworkInterfaceInfo>>>,
  commands: [] as string[],
  /** Resolver instances constructed by the in-process (Windows) DNS read. */
  resolvers: 0
}))

// The Windows DNS read is in-process: Node's dns.Resolver, scripted through h.dns.
vi.mock('dns', () => ({
  Resolver: class {
    constructor() { h.resolvers++ }
    getServers(): string[] {
      if (h.dns === 'fail') throw new Error('no channel')
      return h.dns
    }
  }
}))

vi.mock('child_process', () => ({
  exec: (cmd: string, _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
    h.commands.push(cmd)
    if (cmd.includes('Get-NetAdapter')) {
      return h.adapters === 'fail' ? cb(new Error('timed out'), '') : cb(null, JSON.stringify(h.adapters))
    }
    if (h.dns === 'fail') return cb(new Error('timed out'), '')
    const body = cmd.includes('resolv.conf') ? h.dns.map((s) => `nameserver ${s}`).join('\n') : h.dns.join('\n')
    return cb(null, body)
  }
}))

vi.mock('os', () => {
  const os = { networkInterfaces: () => h.ifaces, hostname: () => 'host' }
  return { ...os, default: os }
})

const route = vi.hoisted((): RouteScript => ({ routed: null, mode: 'answer', sockets: 0, open: 0, sends: 0 }))
vi.mock('dgram', async () => (await import('./helpers/route-probe')).dgramDouble(route))

import { configureOpsecMonitor, startOpsecMonitor, stopOpsecMonitor, setVpnAdapters, type OpsecStateDelta } from '../src/main/services/opsec-state'
import { DEFAULT_VPN_ADAPTERS } from '../src/core/config'
import { resetRoute } from './helpers/route-probe'

const POLL = 30_000
const realPlatform = process.platform
const setPlatform = (p: NodeJS.Platform): void => { Object.defineProperty(process, 'platform', { value: p, configurable: true }) }
const up = (address: string, mac = '02:00:00:00:00:01'): Array<Partial<NetworkInterfaceInfo>> => [{ address, family: 'IPv4', internal: false, mac }]
const describeRuns = (): number => h.commands.filter((c) => c.includes('Get-NetAdapter')).length

let events: OpsecStateDelta[]
/** Start the monitor and let its seeding poll finish. */
async function start(): Promise<void> {
  startOpsecMonitor()
  await vi.advanceTimersByTimeAsync(0)
}
async function polls(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await vi.advanceTimersByTimeAsync(POLL)
}

beforeEach(() => {
  vi.useFakeTimers()
  events = []
  h.dns = ['10.0.0.1', '10.0.0.2']
  h.adapters = [{ name: 'Wi-Fi', description: 'Intel(R) Wi-Fi 6E AX211 160MHz' }]
  h.ifaces = { 'Wi-Fi': up('192.168.1.10') }
  h.commands = []
  h.resolvers = 0
  resetRoute(route)
  setVpnAdapters(DEFAULT_VPN_ADAPTERS)
  configureOpsecMonitor((delta) => { events.push(delta) })
})

afterEach(() => {
  stopOpsecMonitor()
  vi.useRealTimers()
  setPlatform(realPlatform)
})

describe('a DNS probe that fails is not a reading (#885)', () => {
  it('records nothing while the probe fails and nothing when it works again', async () => {
    setPlatform('win32')
    await start()
    h.dns = 'fail'
    await polls(10)
    h.dns = ['10.0.0.1', '10.0.0.2']
    await polls(5)
    expect(events).toEqual([])
  })

  it('does the same where the resolvers are read from a file', async () => {
    setPlatform('linux')
    await start()
    h.dns = 'fail'
    await polls(10)
    h.dns = ['10.0.0.1', '10.0.0.2']
    await polls(5)
    expect(events).toEqual([])
  })

  it('still records a change that holds for three polls', async () => {
    setPlatform('win32')
    await start()
    h.dns = ['172.16.0.53']
    await polls(2)
    expect(events).toEqual([])
    await polls(1)
    expect(events).toEqual([{ dns: { from: ['10.0.0.1', '10.0.0.2'], to: ['172.16.0.53'] } }])
  })

  it('a failed poll neither counts towards a pending change nor cancels it', async () => {
    setPlatform('win32')
    await start()
    h.dns = ['172.16.0.53']
    await polls(2)
    h.dns = 'fail'
    await polls(4)
    expect(events).toEqual([])
    h.dns = ['172.16.0.53']
    await polls(1)
    expect(events).toEqual([{ dns: { from: ['10.0.0.1', '10.0.0.2'], to: ['172.16.0.53'] } }])
  })

  it('records the resolvers really going away: the probe ran and listed none', async () => {
    setPlatform('win32')
    await start()
    h.dns = []
    await polls(3)
    expect(events).toEqual([{ dns: { from: ['10.0.0.1', '10.0.0.2'], to: [] } }])
  })

  it('adopts the first reading silently when the probe failed at the start', async () => {
    setPlatform('win32')
    h.dns = 'fail'
    await start()
    await polls(2)
    h.dns = ['10.0.0.1', '10.0.0.2']
    await polls(5)
    expect(events).toEqual([])
    h.dns = ['172.16.0.53']
    await polls(3)
    expect(events).toEqual([{ dns: { from: ['10.0.0.1', '10.0.0.2'], to: ['172.16.0.53'] } }])
  })
})

describe('Windows reads the resolvers in-process and says so once when it cannot (#39)', () => {
  const dnsCommands = (): string[] => h.commands.filter((c) => c.includes('Get-DnsClientServerAddress'))

  it('never starts a DNS process, and reads through a fresh Resolver each poll', async () => {
    setPlatform('win32')
    await start()
    await polls(5)
    expect(dnsCommands()).toEqual([])
    expect(h.resolvers).toBe(6)
  })

  it('a change read in-process is one dns delta after three stable polls', async () => {
    setPlatform('win32')
    await start()
    h.dns = ['172.16.0.53']
    await polls(2)
    expect(events).toEqual([])
    await polls(5)
    expect(events).toEqual([{ dns: { from: ['10.0.0.1', '10.0.0.2'], to: ['172.16.0.53'] } }])
    expect(dnsCommands()).toEqual([])
  })

  describe('the failure line', () => {
    let warn: ReturnType<typeof vi.spyOn>
    beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}) })
    afterEach(() => { warn.mockRestore() })
    const dnsWarns = (): unknown[][] => warn.mock.calls.filter((c) => String(c[0]).startsWith('[opsec] DNS resolvers could not be read'))

    it('one warn per streak, no event, and a second only after a success in between', async () => {
      setPlatform('win32')
      await start()
      h.dns = 'fail'
      await polls(6)
      expect(events).toEqual([])
      expect(dnsWarns()).toHaveLength(1)
      h.dns = ['10.0.0.1', '10.0.0.2']
      await polls(2)
      expect(dnsWarns()).toHaveLength(1)
      h.dns = 'fail'
      await polls(4)
      expect(dnsWarns()).toHaveLength(2)
      expect(events).toEqual([])
    })

    it('warns when the very first read fails, and again after a stop and restart', async () => {
      setPlatform('linux')
      h.dns = 'fail'
      await start()
      await polls(3)
      expect(dnsWarns()).toHaveLength(1)
      stopOpsecMonitor()
      await start()
      expect(dnsWarns()).toHaveLength(2)
    })

    it('says nothing while every read works', async () => {
      setPlatform('win32')
      await start()
      await polls(4)
      expect(dnsWarns()).toHaveLength(0)
    })
  })
})

describe('a Windows tunnel is recognised by its adapter description (#880)', () => {
  it('a WireGuard tunnel named after its config file is a VPN', async () => {
    setPlatform('win32')
    await start()
    h.adapters = [...(h.adapters as []), { name: 'wt0', description: 'WireGuard Tunnel' }]
    h.ifaces = { ...h.ifaces, wt0: up('10.8.0.2') }
    await polls(1)
    expect(events).toEqual([{ vpn: { from: [], to: ['wt0'] } }])
  })

  it('so is one that Windows gave a localised default name', async () => {
    setPlatform('win32')
    h.adapters = [...(h.adapters as []), { name: '乙太網路 3', description: 'Fortinet SSL VPN Virtual Ethernet Adapter' }]
    await start()
    h.ifaces = { ...h.ifaces, '乙太網路 3': up('10.212.134.5') }
    await polls(1)
    expect(events).toEqual([{ vpn: { from: [], to: ['乙太網路 3'] } }])
  })

  it('the default patterns do not take ordinary adapters for a VPN', async () => {
    setPlatform('win32')
    h.adapters = [
      { name: 'Wi-Fi', description: 'Intel(R) Wi-Fi 6E AX211 160MHz' },
      { name: 'vEthernet (Default Switch)', description: 'Hyper-V Virtual Ethernet Adapter #2' },
      { name: 'VMware Network Adapter VMnet8', description: 'VMware Virtual Ethernet Adapter for VMnet8' },
      { name: 'Ethernet', description: 'Realtek PCIe GbE Family Controller' }
    ]
    await start()
    h.ifaces = {
      ...h.ifaces,
      'vEthernet (Default Switch)': up('172.20.0.1'),
      'VMware Network Adapter VMnet8': up('192.168.80.1'),
      Ethernet: up('192.168.1.11')
    }
    await polls(2)
    expect(events).toEqual([])
  })

  it('asks for the descriptions at the start and when the interfaces change, not on every poll', async () => {
    setPlatform('win32')
    await start()
    expect(describeRuns()).toBe(1)
    await polls(20)
    expect(describeRuns()).toBe(1)
    h.ifaces = { ...h.ifaces, wt0: up('10.8.0.2') }
    await polls(1)
    expect(describeRuns()).toBe(2)
  })

  it('a tunnel that was up all along is not reported as coming up when the descriptions arrive late', async () => {
    setPlatform('win32')
    h.adapters = 'fail'
    h.ifaces = { ...h.ifaces, wt0: up('10.8.0.2') }
    await start()
    await polls(5)
    expect(describeRuns()).toBe(1) // a failure is not retried on every poll
    h.adapters = [{ name: 'Wi-Fi', description: 'Intel(R) Wi-Fi 6E AX211 160MHz' }, { name: 'wt0', description: 'WireGuard Tunnel' }]
    await polls(20) // past the ten-minute retry
    expect(describeRuns()).toBe(2)
    expect(events).toEqual([])
    // and from here it is tracked: taking the tunnel down is an event
    const { wt0: _gone, ...rest } = h.ifaces
    h.ifaces = rest
    await polls(1)
    expect(events).toEqual([{ vpn: { from: ['wt0'], to: [] } }])
  })

  it('does not ask on other platforms, where the name is what there is', async () => {
    setPlatform('linux')
    await start()
    h.ifaces = { ...h.ifaces, wg0: up('10.8.0.2') }
    await polls(1)
    expect(describeRuns()).toBe(0)
    expect(events).toEqual([{ vpn: { from: [], to: ['wg0'] } }])
  })
})

describe('the MAC that is watched is the default route\'s adapter', () => {
  const NO_MAC = '00:00:00:00:00:00'
  const WIFI = '192.168.1.10'
  /** Tunnels and an unplugged USB adapter are listed before the Wi-Fi the machine is on. */
  const laptop = (wifiMac: string): typeof h.ifaces => ({
    Tailscale: up('100.64.0.5', NO_MAC),
    '乙太網路 7': up('169.254.27.166', '02:00:00:00:00:07'),
    'Wi-Fi': up(WIFI, wifiMac)
  })

  it('a randomized Wi-Fi MAC is one event, though other adapters are listed first', async () => {
    setPlatform('linux')
    h.ifaces = laptop('02:00:00:00:00:aa')
    route.routed = WIFI
    await start()
    h.ifaces = laptop('02:00:00:00:00:bb')
    await polls(1)
    expect(events).toEqual([{ primaryMac: { from: '02:00:00:00:00:aa', to: '02:00:00:00:00:bb' } }])
  })

  // Docking moves the route to the dock's Ethernet, which has its own address.
  // The address that is watched changes, and nothing was randomized.
  it('a route that moves to another adapter says so, with both names', async () => {
    setPlatform('linux')
    const docked = (): typeof h.ifaces => ({ ...laptop('02:00:00:00:00:aa'), 'Ethernet 3': up('192.168.1.30', '02:00:00:00:00:e3') })
    h.ifaces = docked()
    route.routed = WIFI
    await start()
    route.routed = '192.168.1.30'
    await polls(1)
    expect(events).toEqual([{
      primaryMac: { from: '02:00:00:00:00:aa', to: '02:00:00:00:00:e3' },
      primaryAdapter: { from: 'Wi-Fi', to: 'Ethernet 3' }
    }])
  })

  it('an adapter that is not on the route coming and going is not a MAC change', async () => {
    setPlatform('linux')
    h.ifaces = laptop('02:00:00:00:00:aa')
    route.routed = WIFI
    await start()
    const { '乙太網路 7': _unplugged, ...rest } = h.ifaces
    h.ifaces = rest
    await polls(1)
    h.ifaces = laptop('02:00:00:00:00:aa')
    await polls(1)
    expect(events).toEqual([])
  })

  it('asking for the route sends nothing and leaves no socket open', async () => {
    setPlatform('linux')
    route.routed = WIFI
    await start()
    await polls(10)
    expect(route).toMatchObject({ sockets: 11, open: 0, sends: 0 })
  })
})
