import type { GatedIpc } from './gate'
import { API_BIND_HOST, isApiPort, MAX_API_PORT, MIN_API_PORT, type LocalApiMove, type LocalApiStatus } from '../../core/api-prefs'
import { getApiPort, moveApiServer, rotateOperatorToken } from '../../core/api-server'
import { readApiPrefs, writeApiPrefs } from '../services/api-prefs'

export interface LocalApiIpcDeps {
  /** `~/.redlog`, where api-prefs.json lives. */
  prefsDir: string
  /** The API moved: what filters RedLog's own traffic follows it. */
  onPortMoved(port: number): void
}

function status(prefsDir: string): LocalApiStatus {
  return { host: API_BIND_HOST, port: getApiPort(), preferredPort: readApiPrefs(prefsDir).port, minPort: MIN_API_PORT, maxPort: MAX_API_PORT }
}

/** C3.2: Settings → the local API. The renderer gives a number; the address is
 *  never the renderer's to choose. */
export function registerLocalApiIpc(ipc: GatedIpc, deps: LocalApiIpcDeps): void {
  // One move at a time: a second Save waits for the first to bind or fail.
  let moving: Promise<unknown> = Promise.resolve()
  ipc.handle('localApi:status', () => status(deps.prefsDir))
  ipc.handle('localApi:setPort', (_e, raw: unknown) => {
    const run = moving.then(async (): Promise<LocalApiMove> => {
      if (!isApiPort(raw)) return { ok: false, port: getApiPort(), error: 'invalid-port', status: status(deps.prefsDir) }
      const moved = await moveApiServer(raw)
      if (!moved.ok) return { ...moved, status: status(deps.prefsDir) }
      deps.onPortMoved(moved.port)
      // Kept only once the API answers there, so the next start asks for a
      // port that was free when it was chosen. Not kept is said, not only
      // logged: the next start goes back to the old port.
      let kept = true
      try { writeApiPrefs(deps.prefsDir, { port: raw }) } catch (e) {
        kept = false
        console.error('[api] the port was not kept for the next start:', (e as Error).message)
      }
      return { ...moved, kept, status: status(deps.prefsDir) }
    })
    moving = run.catch(() => {})
    return run
  })
  // C3.2: the open project's operator token. The renderer asks only after
  // the operator confirmed what it costs; the answer names the files the new
  // value is in, never the value.
  ipcMain.handle('localApi:rotateToken', () => rotateOperatorToken())
}
