import fs from 'node:fs'
import path from 'node:path'
import { app, shell, type IpcMain, type Tray } from 'electron'
import type { IpcContext } from './types'
import { setTrayText } from '../tray'
import { debugLogPath, isDebugLogEnabled, setDebugLogEnabled } from '../../core/debug-log'
import { findCli } from '../../core/shipped-file'
import { externalUrlAllowed } from '../../core/external-url'
import { parseQuitText, type QuitText } from '../quit-guard'
import { checkForUpdates, getUpdateStatus, onUpdateStatus, cancelUpdateDownload, installReadyUpdate, autoCheckForUpdates, takeUpdateOutcome } from '../services/updater'

export interface AppIpcDeps {
  /** The e2e harness: it never reaches the release server and never gets a
   *  native dialog it cannot answer. */
  e2e: boolean
  /** The entry file's own directory. A shared module such as this one can be
   *  hoisted into out/main/chunks, one level further down, so its own
   *  __dirname is not where the CLI is looked up from. */
  entryDir: string
  getTray: () => Tray | null
  setQuitText: (text: QuitText) => void
}

// #179: moved out of src/main/index.ts unchanged: updates, the CLI path, the
// debug log switch, the quit and tray wording, quit, and openExternal.
export function registerAppIpc(ipcMain: IpcMain, ctx: Pick<IpcContext, 'getMainWindow' | 'send'>, deps: AppIpcDeps): void {
  // --- Updates ---
  ipcMain.handle('app:checkForUpdates', () => checkForUpdates())
  // The window asks at launch and when the project picker comes up (rulings 96,
  // 97). The e2e harness never reaches the release server and never gets a
  // native dialog it cannot answer.
  ipcMain.handle('app:autoCheckForUpdates', () => (deps.e2e ? undefined : autoCheckForUpdates()))
  ipcMain.handle('app:updateStatus', () => getUpdateStatus())
  ipcMain.handle('app:cancelUpdate', () => cancelUpdateDownload())
  ipcMain.handle('app:installUpdate', () => installReadyUpdate())
  ipcMain.handle('app:takeUpdateOutcome', () => takeUpdateOutcome())
  ipcMain.handle('app:cliPath', () => findCli(deps.entryDir))
  onUpdateStatus((status) => ctx.send(ctx.getMainWindow(), 'app:updateStatusChanged', status))
  // --- Debug log (machine-wide switch; see core/debug-log.ts) ---
  ipcMain.handle('debug:status', () => ({ enabled: isDebugLogEnabled(), path: debugLogPath() }))
  ipcMain.handle('debug:set', (_e, on: unknown) => {
    setDebugLogEnabled(on === true)
    return { enabled: isDebugLogEnabled(), path: debugLogPath() }
  })
  ipcMain.handle('debug:reveal', async () => {
    const file = debugLogPath()
    if (fs.existsSync(file)) shell.showItemInFolder(file)
    else if (await shell.openPath(path.dirname(file))) throw new Error('Could not open the log folder')
  })
  ipcMain.on('app:setQuitText', (_e, raw: unknown) => {
    const parsed = parseQuitText(raw)
    if (parsed) deps.setQuitText(parsed)
  })
  ipcMain.on('app:setTrayText', (_e, raw: unknown) => { setTrayText(deps.getTray(), raw) })
  // The palette's "Quit RedLog": the same quit as the tray's, confirmation included.
  ipcMain.on('app:quit', () => { app.quit() })
  // Renderer needs a way to open a URL in the operator's real browser (marks
  // page, plugin homepage, etc.). Only http/https allowed — Electron's
  // openExternal can dispatch file:/// and other schemes with unbounded side
  // effects, and untrusted plugin content might reach this handler.
  ipcMain.handle('app:openExternal', async (_e, url: string) => {
    try {
      // http(s) only, and no `user:pass@` — credentials in a link are handed
      // to the OS and the browser along with it (external-url.ts).
      if (!externalUrlAllowed(url)) return { ok: false, error: 'url not allowed' }
      await shell.openExternal(url)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })
}
