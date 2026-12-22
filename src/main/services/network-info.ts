import { exec, execFile } from 'child_process'
import { existsSync } from 'fs'
import { readPrimaryInterface } from './primary-interface'

// The active network link: Wi-Fi SSID or wired. Read entirely from local system
// tools (no network egress), so it fits RedLog's quiet-by-default posture.
//
// "Active" is the adapter the internal IP is read from (primary-interface.ts),
// not whichever radio happens to be associated. Windows and Linux used to ask
// the Wi-Fi tools first and report an SSID whenever one was connected, so a
// docked laptop routing over Ethernet showed the Ethernet address beside the
// Wi-Fi's name. The platform code below now answers one question about one
// adapter: is this the Wi-Fi radio, and if so what is it joined to.
//
// When the default route leaves through a tunnel, the internal IP is the
// tunnel's, and so is the name: `tunnel` carries the adapter's own name. It
// used to carry the SSID of the Wi-Fi underneath, which put a 100.x address
// beside a network that address is not on.
export interface NetworkLink {
  type: 'wifi' | 'wired' | 'tunnel' | 'unknown'
  /** SSID for Wi-Fi; the adapter's name for a tunnel; empty for wired/unknown
   *  (the UI localises the wired label) */
  name: string
}

/** `network.showWifiName`: off drops the SSID before any surface sees it,
 *  keeping the link type — the SSID names the building the operator is in. */
export function linkForDisplay(link: NetworkLink, showWifiName: boolean): NetworkLink {
  return link.type === 'wifi' && !showWifiName ? { type: 'wifi', name: '' } : link
}

// A GUI-launched Electron app inherits a minimal PATH that usually omits /sbin
// and /usr/sbin — exactly where `route`, `networksetup`, `ipconfig`, and `ip`
// live. Without this every probe below would silently exec-fail and we'd always
// report 'unknown'. Prepend the standard system dirs so the tools resolve.
const SYS_PATH = ['/sbin', '/usr/sbin', '/usr/bin', '/bin'].join(':')

function run(cmd: string, timeout = 2500): Promise<string> {
  return new Promise((resolve) => {
    const env = process.platform === 'win32'
      ? process.env
      : { ...process.env, PATH: `${SYS_PATH}:${process.env.PATH ?? ''}` }
    exec(cmd, { timeout, windowsHide: true, env }, (err, stdout) => resolve(err ? '' : stdout))
  })
}

/** As `run`, without a shell: for a command that takes an interface name. */
function runFile(file: string, args: string[], timeout = 2500): Promise<string> {
  return new Promise((resolve) => {
    const env = { ...process.env, PATH: `${SYS_PATH}:${process.env.PATH ?? ''}` }
    execFile(file, args, { timeout, windowsHide: true, env }, (err, stdout) => resolve(err ? '' : String(stdout)))
  })
}

/** The adapter the link is asked about. */
interface Adapter { name: string; mac: string }

/** What an adapter is joined to: an SSID, `''` for Wi-Fi whose name could not
 *  be read, or `null` when the adapter is not a Wi-Fi radio. */
type Ssid = string | null

async function ssidMac({ name }: Adapter): Promise<Ssid> {
  // Which hardware-port device is the Wi-Fi radio.
  const ports = await run('networksetup -listallhardwareports')
  const wifiDev = ports.match(/Hardware Port:\s*Wi-Fi[\s\S]*?Device:\s*(\S+)/)?.[1] ?? ''
  if (!wifiDev || name !== wifiDev) return null

  // macOS 14+ (Sonoma/Sequoia) treats the SSID as location-sensitive: without
  // a Location Services grant, `ipconfig getsummary` returns the literal string
  // "<redacted>" and `networksetup -getairportnetwork` says "not associated".
  // Reject those placeholders and fall back to an unnamed Wi-Fi link so the UI
  // shows a generic "Wi-Fi" label instead of the raw "<redacted>".
  const usable = (s?: string): string => {
    const v = s?.trim() ?? ''
    if (!v || /^<.*>$/.test(v) || /redacted|not associated/i.test(v)) return ''
    return v
  }
  const summary = await run(`ipconfig getsummary ${wifiDev}`)
  const ssid = usable(summary.match(/^\s*SSID\s*:\s*(.+)$/im)?.[1])
  if (ssid) return ssid
  const ssidOut = await run(`networksetup -getairportnetwork ${wifiDev}`)
  return usable(ssidOut.match(/Current Wi-Fi Network:\s*(.+)/)?.[1])
}

async function ssidWindows({ name, mac }: Adapter): Promise<Ssid> {
  // One block per wireless interface. The adapter is found by its hardware
  // address, which reads the same in every display language; the labels do
  // not ("State : connected" is English only). The name on the block's first
  // line is the second chance, for a report that prints the address otherwise.
  const out = await run('netsh wlan show interfaces')
  const valueOf = (line: string): string => line.slice(line.indexOf(':') + 1).trim()
  const sameMac = (value: string): boolean => value.replace(/-/g, ':').toLowerCase() === mac.toLowerCase()
  for (const block of out.split(/\r?\n\s*\r?\n/)) {
    const fields = block.split(/\r?\n/).filter((line) => line.includes(':'))
    const byAddress = fields.some((line) => sameMac(valueOf(line)))
    const byName = fields.length > 0 && valueOf(fields[0]) === name
    if (!byAddress && !byName) continue
    // Anchored at the start of the line, so "AP BSSID" is not taken for it.
    // A radio that is not joined to anything has no SSID line at all.
    return fields.map((line) => /^\s*SSID\s*:(.*)$/.exec(line)?.[1].trim()).find((v) => v !== undefined) ?? ''
  }
  return null
}

async function ssidLinux({ name }: Adapter): Promise<Ssid> {
  // The kernel says which interfaces are radios; no tool has to be installed
  // for that. Reading the SSID needs one of two that may not be.
  if (!existsSync(`/sys/class/net/${name}/wireless`)) return null
  const ssid = (await runFile('iwgetid', [name, '-r'])).trim()
  if (ssid) return ssid
  // Terse output escapes ":" and "\\" inside a field; the SSID is last so
  // that everything after the device is the name.
  const prefix = `yes:${name.replace(/[\\:]/g, '\\$&')}:`
  const row = (await runFile('nmcli', ['-t', '-f', 'active,device,ssid', 'dev', 'wifi'])).split('\n').find((l) => l.startsWith(prefix))
  return row ? row.slice(prefix.length).trim().replace(/\\(.)/g, '$1') : ''
}

export async function detectLink(): Promise<NetworkLink> {
  try {
    const { adapter, mac, tunnel } = await readPrimaryInterface()
    if (tunnel) return { type: 'tunnel', name: tunnel }
    if (!adapter || !mac) return { type: 'unknown', name: '' }
    const asked: Adapter = { name: adapter, mac }
    const ssid = process.platform === 'darwin' ? await ssidMac(asked)
      : process.platform === 'win32' ? await ssidWindows(asked)
        : await ssidLinux(asked)
    return ssid === null ? { type: 'wired', name: '' } : { type: 'wifi', name: ssid }
  } catch {
    return { type: 'unknown', name: '' }
  }
}
