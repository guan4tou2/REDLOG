import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrimaryInterface } from '../src/main/services/primary-interface'

// detectLink (src/main/services/network-info.ts): the network named beside the
// internal IP on the HUD.
//
// The fault this pins: Windows and Linux asked the Wi-Fi tools first and
// reported an SSID whenever a radio was associated, whichever adapter the
// traffic left through. A docked laptop routing over Ethernet showed the
// Ethernet address with the Wi-Fi's name under it. The link is now asked about
// one adapter, the one the internal IP is read from, and each platform answers
// only "is that the Wi-Fi radio, and what is it joined to".
//
// The primary adapter and every system tool are scripted; the platform is
// forced per test, so all three branches run on every CI leg.

const h = vi.hoisted(() => ({
  primary: null as PrimaryInterface | null | 'throw',
  /** Output per command, matched by a substring of the command line; a command
   *  with no entry fails, as a tool that is not installed does. */
  tools: {} as Record<string, string>,
  /** Interfaces the kernel lists as radios (Linux). */
  radios: [] as string[],
  shell: [] as string[],
  direct: [] as Array<{ file: string; args: string[] }>
}))

vi.mock('../src/main/services/primary-interface', () => ({
  readPrimaryInterface: async (): Promise<PrimaryInterface> => {
    if (h.primary === 'throw') throw new Error('uv_interface_addresses failed')
    return h.primary ?? { address: null, mac: null, adapter: null, tunnel: null }
  }
}))

const answer = (line: string, cb: (err: Error | null, stdout: string) => void): void => {
  const key = Object.keys(h.tools).find((k) => line.includes(k))
  if (key === undefined) cb(new Error('command not found'), '')
  else cb(null, h.tools[key])
}
vi.mock('child_process', () => ({
  exec: (cmd: string, _opts: unknown, cb: (err: Error | null, stdout: string) => void) => { h.shell.push(cmd); answer(cmd, cb) },
  execFile: (file: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
    h.direct.push({ file, args })
    answer([file, ...args].join(' '), cb)
  }
}))

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  const existsSync = (p: import('fs').PathLike): boolean => {
    const m = /^\/sys\/class\/net\/(.+)\/wireless$/.exec(String(p))
    return m ? h.radios.includes(m[1]) : actual.existsSync(p)
  }
  return { ...actual, existsSync, default: { ...actual, existsSync } }
})

import { detectLink } from '../src/main/services/network-info'

const realPlatform = process.platform
const setPlatform = (p: NodeJS.Platform): void => { Object.defineProperty(process, 'platform', { value: p, configurable: true }) }
const on = (adapter: string, mac: string, address = '192.168.1.20'): PrimaryInterface => ({ address, mac, adapter, tunnel: null })

beforeEach(() => {
  h.primary = null
  h.tools = {}
  h.radios = []
  h.shell = []
  h.direct = []
})

afterEach(() => { setPlatform(realPlatform) })

describe('Windows', () => {
  const WIFI_MAC = '02:00:00:00:00:20'
  /** `netsh wlan show interfaces`, as an English Windows prints one joined radio. */
  const radio = (name: string, mac: string, ssid: string | null): string => [
    `    Name                   : ${name}`,
    '    Description            : Intel(R) Wi-Fi 6E AX211 160MHz',
    `    Physical address       : ${mac}`,
    `    State                  : ${ssid === null ? 'disconnected' : 'connected'}`,
    ...(ssid === null ? [] : [`    SSID                   : ${ssid}`, '    AP BSSID               : 0a:00:00:00:00:01']),
    '    Radio type             : 802.11ac'
  ].join('\r\n')
  const report = (...radios: string[]): string =>
    `\r\nThere is ${radios.length} interface on the system: \r\n\r\n${radios.join('\r\n\r\n')}\r\n\r\n`

  beforeEach(() => { setPlatform('win32') })

  it('the Wi-Fi the route leaves through is named', async () => {
    h.primary = on('Wi-Fi', WIFI_MAC)
    h.tools = { 'netsh wlan show interfaces': report(radio('Wi-Fi', WIFI_MAC, 'Client-HQ-5G')) }
    expect(await detectLink()).toEqual({ type: 'wifi', name: 'Client-HQ-5G' })
  })

  it('a wired adapter on the route is wired, though a Wi-Fi is joined as well', async () => {
    h.primary = on('Ethernet', '02:00:00:00:00:11', '192.168.1.11')
    h.tools = { 'netsh wlan show interfaces': report(radio('Wi-Fi', WIFI_MAC, 'Client-HQ-5G')) }
    expect(await detectLink()).toEqual({ type: 'wired', name: '' })
  })

  it('of two radios, the one on the route is the one named', async () => {
    h.primary = on('Wi-Fi 2', '02:00:00:00:00:22')
    h.tools = { 'netsh wlan show interfaces': report(radio('Wi-Fi', WIFI_MAC, 'Guest'), radio('Wi-Fi 2', '02:00:00:00:00:22', 'Lab')) }
    expect(await detectLink()).toEqual({ type: 'wifi', name: 'Lab' })
  })

  it('the radio is found by its address when the labels are in another language', async () => {
    h.primary = on('Wi-Fi', WIFI_MAC)
    h.tools = { 'netsh wlan show interfaces': [
      '', '系統上有 1 個介面: ', '',
      '    名稱                   : Wi-Fi',
      `    實體位址               : ${WIFI_MAC.toUpperCase().replace(/:/g, '-')}`,
      '    狀態                   : 已連線',
      '    SSID                   : Client-HQ-5G',
      '    AP BSSID               : 0a:00:00:00:00:01', ''
    ].join('\r\n') }
    expect(await detectLink()).toEqual({ type: 'wifi', name: 'Client-HQ-5G' })
  })

  it('and by its name when the address printed is another one', async () => {
    h.primary = on('Wi-Fi', WIFI_MAC)
    h.tools = { 'netsh wlan show interfaces': report(radio('Wi-Fi', '02:00:00:00:00:99', 'Client-HQ-5G')) }
    expect(await detectLink()).toEqual({ type: 'wifi', name: 'Client-HQ-5G' })
  })

  it('a radio joined to nothing is Wi-Fi without a name; the BSSID line is not the SSID', async () => {
    h.primary = on('Wi-Fi', WIFI_MAC)
    // The BSSID line sits inside the radio's own block, as a roaming radio prints it.
    h.tools = { 'netsh wlan show interfaces': report(radio('Wi-Fi', WIFI_MAC, null) + '\r\n    AP BSSID               : 0a:00:00:00:00:01') }
    expect(await detectLink()).toEqual({ type: 'wifi', name: '' })
  })

  it('asks netsh once and starts nothing else', async () => {
    h.primary = on('Ethernet', '02:00:00:00:00:11')
    h.tools = { 'netsh wlan show interfaces': report(radio('Wi-Fi', WIFI_MAC, 'Client-HQ-5G')) }
    await detectLink()
    expect(h.shell).toEqual(['netsh wlan show interfaces'])
    expect(h.direct).toEqual([])
  })

  it('a machine where netsh cannot answer has an adapter that is not known to be Wi-Fi', async () => {
    h.primary = on('Wi-Fi', WIFI_MAC)
    expect(await detectLink()).toEqual({ type: 'wired', name: '' })
  })
})

describe('macOS', () => {
  const PORTS = [
    'Hardware Port: Thunderbolt Ethernet', 'Device: en7', 'Ethernet Address: 02:00:00:00:00:11', '',
    'Hardware Port: Wi-Fi', 'Device: en0', 'Ethernet Address: 02:00:00:00:00:20', ''
  ].join('\n')

  beforeEach(() => { setPlatform('darwin') })

  it('the Wi-Fi device on the route is named', async () => {
    h.primary = on('en0', '02:00:00:00:00:20')
    h.tools = { listallhardwareports: PORTS, 'ipconfig getsummary en0': '  SSID : Client-HQ-5G\n  BSSID : 0a:00:00:00:00:01\n' }
    expect(await detectLink()).toEqual({ type: 'wifi', name: 'Client-HQ-5G' })
  })

  it('a name the system withholds leaves Wi-Fi without a name', async () => {
    h.primary = on('en0', '02:00:00:00:00:20')
    h.tools = {
      listallhardwareports: PORTS,
      'ipconfig getsummary en0': '  SSID : <redacted>\n',
      getairportnetwork: 'You are not associated with an AirPort network.\n'
    }
    expect(await detectLink()).toEqual({ type: 'wifi', name: '' })
  })

  it('a dock\'s Ethernet on the route is wired, and the Wi-Fi is not asked for its name', async () => {
    h.primary = on('en7', '02:00:00:00:00:11')
    h.tools = { listallhardwareports: PORTS, 'ipconfig getsummary en0': '  SSID : Client-HQ-5G\n' }
    expect(await detectLink()).toEqual({ type: 'wired', name: '' })
    expect(h.shell).toEqual(['networksetup -listallhardwareports'])
  })
})

describe('Linux', () => {
  beforeEach(() => { setPlatform('linux') })

  it('the radio on the route is named, and it is asked by name without a shell', async () => {
    h.primary = on('wlan0', '02:00:00:00:00:20')
    h.radios = ['wlan0']
    h.tools = { 'iwgetid wlan0 -r': 'Client-HQ-5G\n' }
    expect(await detectLink()).toEqual({ type: 'wifi', name: 'Client-HQ-5G' })
    expect(h.direct).toEqual([{ file: 'iwgetid', args: ['wlan0', '-r'] }])
    expect(h.shell).toEqual([])
  })

  it('NetworkManager answers when iwgetid is not installed, colons in the name included', async () => {
    h.primary = on('wlan0', '02:00:00:00:00:20')
    h.radios = ['wlan0']
    h.tools = { 'nmcli -t -f active,device,ssid dev wifi': 'no:wlan0:Guest\nyes:wlan1:Other\nyes:wlan0:Lab\\:5G\n' }
    expect(await detectLink()).toEqual({ type: 'wifi', name: 'Lab:5G' })
  })

  it('a radio whose name no tool can read is still Wi-Fi', async () => {
    h.primary = on('wlan0', '02:00:00:00:00:20')
    h.radios = ['wlan0']
    expect(await detectLink()).toEqual({ type: 'wifi', name: '' })
  })

  it('a wired adapter on the route is wired, though a radio is joined as well, and no tool is run', async () => {
    h.primary = on('eth0', '02:00:00:00:00:11')
    h.radios = ['wlan0']
    h.tools = { 'iwgetid wlan0 -r': 'Client-HQ-5G\n' }
    expect(await detectLink()).toEqual({ type: 'wired', name: '' })
    expect([h.shell, h.direct]).toEqual([[], []])
  })

  it('an interface name is an argument, never part of a command line', async () => {
    h.primary = on('wl$(id)', '02:00:00:00:00:20')
    h.radios = ['wl$(id)']
    await detectLink()
    expect(h.shell).toEqual([])
    expect(h.direct[0]).toEqual({ file: 'iwgetid', args: ['wl$(id)', '-r'] })
  })
})

// The internal IP is the tunnel's when the route leaves through one. The name
// beside it used to be the SSID of the Wi-Fi underneath: a 100.x address shown
// with a network that address is not on.
describe('a route that leaves through a tunnel', () => {
  it.each(['win32', 'darwin', 'linux'] as const)('is named after the tunnel adapter on %s, and no tool is run', async (platform) => {
    setPlatform(platform)
    // A Wi-Fi is joined underneath, and it is the hardware adapter.
    h.primary = { address: '100.64.0.5', mac: '02:00:00:00:00:20', adapter: 'Wi-Fi', tunnel: 'Tailscale' }
    h.radios = ['Wi-Fi']
    expect(await detectLink()).toEqual({ type: 'tunnel', name: 'Tailscale' })
    expect([h.shell, h.direct]).toEqual([[], []])
  })

  it('with no hardware adapter beside it is still the tunnel', async () => {
    setPlatform('linux')
    h.primary = { address: '10.8.0.2', mac: null, adapter: null, tunnel: 'tun0' }
    expect(await detectLink()).toEqual({ type: 'tunnel', name: 'tun0' })
  })
})

describe('with no adapter to ask about', () => {
  it('nothing up is unknown, and no tool is run', async () => {
    setPlatform('win32')
    expect(await detectLink()).toEqual({ type: 'unknown', name: '' })
    expect([h.shell, h.direct]).toEqual([[], []])
  })

  it('so is an interface list that could not be read', async () => {
    setPlatform('linux')
    h.primary = 'throw'
    expect(await detectLink()).toEqual({ type: 'unknown', name: '' })
  })
})
