// The proxied capture browser's settings and their defaults — one copy for the
// config defaults, the launcher and the Settings page.
//
// No imports: the renderer bundles this file.

export interface BrowserConfig {
  binary: string        // a path; '' = use `choice`
  /** A browser-catalog id (chrome, brave, firefox, ...). Absent or '' = the
   *  first supported browser found. `binary`, when set, wins. No default, so a
   *  config that never chose one is written as it was. */
  choice?: string
  proxy: string         // e.g. http://127.0.0.1:6661 — '' disables the flag
  cdpPort: number       // remote debugging port, so the mark form can read the tab
  isolateProfile: boolean
  ignoreCertErrors: boolean
  startUrl: string
  extraArgs: string[]
}

export const DEFAULT_BROWSER: Readonly<BrowserConfig> = Object.freeze({
  binary: '',
  proxy: 'http://127.0.0.1:6661',
  cdpPort: 9222,
  isolateProfile: true,
  ignoreCertErrors: false,
  startUrl: '',
  extraArgs: []
})
