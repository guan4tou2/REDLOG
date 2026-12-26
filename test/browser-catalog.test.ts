import { describe, it, expect } from 'vitest'
import { candidatePaths, detectBrowsers, familyOfPath, resolveBrowser, BROWSER_CATALOG, type DetectedBrowser } from '../src/core/browser-catalog'

const HOME = '/Users/op'
const WIN_ENV = { LOCALAPPDATA: 'C:\\Users\\op\\AppData\\Local', PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)' }
const only = (paths: string[]) => (p: string): boolean => paths.includes(p)

describe('detectBrowsers', () => {
  it('finds every catalogued browser on macOS, Arc listed as unsupported, in catalogue order', () => {
    const all = BROWSER_CATALOG.map((b) => candidatePaths(b.id, 'darwin', HOME)[0])
    const found = detectBrowsers('darwin', only(all), HOME)
    expect(found.map((b) => b.id)).toEqual(['chrome', 'chromium', 'brave', 'edge', 'vivaldi', 'arc', 'firefox'])
    expect(found.find((b) => b.id === 'arc')?.unsupported).toBe('arc-no-switches')
    expect(found.filter((b) => b.unsupported).map((b) => b.id)).toEqual(['arc'])
    expect(found.find((b) => b.id === 'firefox')).toMatchObject({ family: 'firefox', path: '/Applications/Firefox.app/Contents/MacOS/firefox' })
  })

  it('finds a per-user macOS install under ~/Applications', () => {
    const found = detectBrowsers('darwin', only([`${HOME}/Applications/Brave Browser.app/Contents/MacOS/Brave Browser`]), HOME)
    expect(found).toEqual([{ id: 'brave', name: 'Brave', family: 'chromium', path: `${HOME}/Applications/Brave Browser.app/Contents/MacOS/Brave Browser` }])
  })

  it('finds Windows machine-wide and per-user installs (Audit P2-5)', () => {
    const paths = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Users\\op\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Users\\op\\AppData\\Local\\Vivaldi\\Application\\vivaldi.exe',
      'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
      'C:\\Users\\op\\AppData\\Local\\Microsoft\\WindowsApps\\Arc.exe'
    ]
    const found = detectBrowsers('win32', only(paths), HOME, WIN_ENV)
    expect(found.map((b) => [b.id, b.path])).toEqual([
      ['chrome', paths[1]], ['edge', paths[0]], ['vivaldi', paths[2]], ['arc', paths[4]], ['firefox', paths[3]]
    ])
  })

  it('looks under %LOCALAPPDATA% only when it is set', () => {
    expect(candidatePaths('chromium', 'win32', HOME, {})).toEqual([])
  })

  it('finds Linux packages and snaps; Arc has no Linux build', () => {
    const found = detectBrowsers('linux', only(['/usr/bin/google-chrome-stable', '/snap/bin/chromium', '/usr/bin/vivaldi-stable', '/usr/bin/firefox']), HOME)
    expect(found.map((b) => [b.id, b.path])).toEqual([
      ['chrome', '/usr/bin/google-chrome-stable'], ['chromium', '/snap/bin/chromium'], ['vivaldi', '/usr/bin/vivaldi-stable'], ['firefox', '/usr/bin/firefox']
    ])
    expect(candidatePaths('arc', 'linux', HOME)).toEqual([])
  })

  it('finds nothing on an empty machine', () => {
    for (const p of ['darwin', 'win32', 'linux'] as const) expect(detectBrowsers(p, () => false, HOME, WIN_ENV)).toEqual([])
  })
})

describe('resolveBrowser', () => {
  const chrome: DetectedBrowser = { id: 'chrome', name: 'Google Chrome', family: 'chromium', path: '/c' }
  const arc: DetectedBrowser = { id: 'arc', name: 'Arc', family: 'chromium', path: '/a', unsupported: 'arc-no-switches' }
  const firefox: DetectedBrowser = { id: 'firefox', name: 'Firefox', family: 'firefox', path: '/f' }

  it('with no choice, takes the first supported browser, as auto-detect did', () => {
    expect(resolveBrowser({ binary: '' }, [arc, firefox, chrome])).toEqual({ path: '/f', family: 'firefox', id: 'firefox' })
    expect(resolveBrowser({ binary: '', choice: '' }, [chrome, firefox])).toEqual({ path: '/c', family: 'chromium', id: 'chrome' })
    expect(resolveBrowser({ binary: '' }, [arc])).toEqual({ error: 'none-found' })
  })

  it('launches the chosen browser', () => {
    expect(resolveBrowser({ binary: '', choice: 'firefox' }, [chrome, firefox])).toEqual({ path: '/f', family: 'firefox', id: 'firefox' })
  })

  it('refuses an unsupported choice, and never swaps in another browser for a missing one', () => {
    expect(resolveBrowser({ binary: '', choice: 'arc' }, [chrome, arc])).toEqual({ error: 'unsupported', id: 'arc' })
    expect(resolveBrowser({ binary: '', choice: 'brave' }, [chrome])).toEqual({ error: 'chosen-missing', id: 'brave' })
  })

  it('lets an explicit binary path win, and knows a Firefox by its file name', () => {
    expect(resolveBrowser({ binary: '/opt/x/chrome', choice: 'firefox' }, [firefox])).toEqual({ path: '/opt/x/chrome', family: 'chromium', id: null })
    expect(resolveBrowser({ binary: '/opt/ff/firefox-esr' }, [])).toEqual({ path: '/opt/ff/firefox-esr', family: 'firefox', id: null })
    expect(resolveBrowser({ binary: '/a' }, [arc])).toEqual({ error: 'unsupported', id: 'arc' })
  })

  it('reads a Firefox path on every platform', () => {
    expect(familyOfPath('C:\\Program Files\\Mozilla Firefox\\firefox.exe')).toBe('firefox')
    expect(familyOfPath('/Applications/Firefox.app/Contents/MacOS/firefox')).toBe('firefox')
    expect(familyOfPath('/usr/bin/chromium')).toBe('chromium')
  })
})
