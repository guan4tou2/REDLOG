// Spec 076 T008 (US2, FR-032; 13 號 C.1 #19 and #23): an optional source that
// nobody has asked for has no process and no timer.
//
// US2's independent test: new install, new project, and nothing is running that
// the operator did not start — no mitmdump child, no CDP poll timer. Two sources
// are named; what main does with each is not the same, and this file says
// which is which.
//
//   #23 managed mitmdump   PASSING PIN. Opening a project starts nothing: mitmdump
//        is spawned only by the `httpCapture:start` handler and by launching the
//        capture browser (Spec 019, owner decision D7). These pins keep a project
//        open from growing a start again.
//
//   #19 CDP poll timer     GONE (#99): the capture browser is read over its
//        pipe, event by event, so the monitor has no timer at all. What is
//        still pinned is where it starts. It is
//        started by `configureCdpMonitor({ enabled: true })`, and index.ts
//        calls that in exactly one place, launching the capture browser. A new
//        project registers none; `onBrowserExit` and `browser:stop` clear it.
//        The 13 号 report's "keeps polling after the browser exits" was fixed
//        after it was written. These are passing pins, so that moving the
//        registration (Phase 8 takes the browser to the host) cannot add a
//        timer at project open unnoticed. They are source-text pins for
//        index.ts, which a test cannot import, and behavioural for the
//        connector, which it can.
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { managedHttpProxy } from '../../src/main/services/managed-http-proxy'
import { startCdpMonitor, stopCdpMonitor, configureCdpMonitor } from '../../src/main/services/cdp-connector'

// index.ts and the IPC module the proxy, browser and CDP handlers moved to
// (#179): one main process, read as one file.
const MAIN_INDEX = ['index.ts', 'ipc/browser.ts']
  .map((f) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', f), 'utf8'))
  .join('\n')
const code = MAIN_INDEX.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

describe('#23 managed mitmdump: what a new project does', () => {
  it('a fresh proxy is stopped', () => {
    expect(managedHttpProxy.status().state).toBe('stopped')
  })

  it('index.ts has no project-open decision to start it', () => {
    expect(code).not.toContain('shouldAutoStartHttpCapture')
    expect(fs.existsSync(path.join(__dirname, '..', '..', 'src', 'core', 'http-autostart.ts'))).toBe(false)
  })

  it('index.ts calls startManagedHttpCapture() only where the operator asks', () => {
    // Four matches: the function declaration, the config-apply dependency (it
    // restarts a proxy that is already running), the `httpCapture:start`
    // handler, and `launchCaptureBrowser` (the last two in ipc/browser.ts,
    // through its deps). A fifth is a start nobody asked for.
    expect(code.match(/startManagedHttpCapture\(\)/g)).toHaveLength(4)
  })
})

describe('#19 CDP poll timer: what registers it today', () => {
  afterEach(() => { stopCdpMonitor(); vi.useRealTimers() })

  it('configuring the monitor without enabling it registers no timer', () => {
    vi.useFakeTimers()
    configureCdpMonitor({ identity: { projectId: 'p', engagementId: 'e', operatorId: 'o' } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starting it registers no timer: without a browser pipe it does nothing, with one it waits for events', () => {
    vi.useFakeTimers()
    startCdpMonitor()
    startCdpMonitor(null)
    expect(vi.getTimerCount()).toBe(0)
    stopCdpMonitor()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('index.ts enables it in exactly one place: launching the capture browser, never at project open', () => {
    const enables = [...code.matchAll(/configureCdpMonitor\(\{[^}]*enabled:\s*true[^}]*\}\)/g)]
    expect(enables).toHaveLength(1)
    // That call sits inside launchCaptureBrowser, after the browser launched.
    const launch = code.slice(code.indexOf('async function launchCaptureBrowser'))
    expect(launch.indexOf(enables[0][0])).toBeGreaterThan(-1)
    expect(launch.indexOf('const result = launchBrowser(')).toBeLessThan(launch.indexOf(enables[0][0]))
    expect(code.match(/\bstartCdpMonitor\(/g) ?? []).toHaveLength(0)
  })

  // #109: the monitor and the `browser_launched` record follow the browser's
  // first answer, so a silent browser is neither read nor recorded as read, and
  // one that ended first leaves neither.
  it('index.ts waits for the browser\'s first answer before it monitors or records', () => {
    const launch = code.slice(code.indexOf('async function launchCaptureBrowser'), code.indexOf("ipcMain.handle('browser:stop'"))
    const at = (s: string): number => launch.indexOf(s)
    expect(at('await settleLaunch(')).toBeGreaterThan(at('const result = launchBrowser('))
    expect(at('if (!settled.ok) return settled')).toBeGreaterThan(at('await settleLaunch('))
    // The wait is seconds long: a project opened meanwhile gets nothing.
    expect(at('deps.isCurrent(open)', at('await settleLaunch('))).toBeGreaterThan(-1)
    const monitor = at('configureCdpMonitor(')
    expect(monitor).toBeGreaterThan(at('deps.isCurrent(open)', at('await settleLaunch(')))
    expect(launch.slice(monitor - 40, monitor)).toContain("settled.transport === 'pipe'")
    expect(at("subtype: 'browser_launched'")).toBeGreaterThan(at('if (!settled.ok) return settled'))
    expect(launch).toContain('cdpTransport: settled.transport')
  })

  it('index.ts clears it when the browser exits and when it is stopped by hand', () => {
    expect(code).toMatch(/onBrowserExit\(\(\) => \{\s*stopCdpMonitor\(\)/)
    expect(code).toMatch(/ipcMain\.handle\('browser:stop', \(\) => \{ stopCdpMonitor\(\)/)
  })
})
