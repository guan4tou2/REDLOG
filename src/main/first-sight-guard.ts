// #315 gap 3: when the app is ready, before any window exists, the IPC gate's
// first-sight listener (ipc/first-sight.ts) must still be the first on
// web-contents-created. If something has put a listener ahead of it, the
// gate's record of each window cannot be trusted, so the app does not start:
// dev and CI exit 70, as the gate's audit does; a packaged build shows a
// neutral error and quits, rather than run with no window and hold the
// single-instance lock. The log says only the event and a listener count.

export interface FirstSightGuardText {
  title: string
  message: string
}

const EN: FirstSightGuardText = {
  title: 'RedLog cannot start',
  message: 'A startup safety check failed, so RedLog stopped. Reinstall RedLog and try again.'
}

const ZH_TW: FirstSightGuardText = {
  title: 'RedLog 無法啟動',
  message: '啟動時的安全檢查沒有通過，RedLog 已停止。請重新安裝 RedLog 後再試一次。'
}

/** The error box's text in the app's two languages, by the system locale. */
export function firstSightGuardText(systemLocale: string): FirstSightGuardText {
  return systemLocale.toLowerCase().startsWith('zh') ? ZH_TW : EN
}

export interface FirstSightGuardDeps {
  isFirst(): boolean
  listenerCount(): number
  /** Dev and CI: stop with exit code 70. Packaged: show the error and quit. */
  strict: boolean
  locale: string
  log(line: string): void
  exit(code: number): void
  errorBox(title: string, message: string): void
  quit(): void
}

/** True when the app may go on. False after it has stopped the app: the
 *  caller then returns before creating any window. */
export function enforceFirstSight(deps: FirstSightGuardDeps): boolean {
  if (deps.isFirst()) return true
  deps.log(`event=web-contents-created listeners=${deps.listenerCount()}`)
  if (deps.strict) {
    deps.exit(70)
  } else {
    const text = firstSightGuardText(deps.locale)
    deps.errorBox(text.title, text.message)
    deps.quit()
  }
  return false
}
