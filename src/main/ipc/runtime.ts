import type { IpcMain } from 'electron'
import { currentScreenRecording } from '../services/capture-prerequisites'
import { runPreflight, type PreflightCommand } from '../../core/runtime-preflight'
import { readExecutionPolicy } from '../../core/powershell-policy'
import { installDependency } from '../services/dependency-installer'
import { invalidateHooksCache as invalidateHooksDetectCache } from '../../core/hooks-manager'
import { invalidateHooksCache } from '../../core/capture-health'
import { listWslDistros, getNetworkMode, installHook as wslInstallHook, previewHookInstall as wslPreviewHookInstall, uninstallHook as wslUninstallHook, runDiagnostics as wslRunDiagnostics } from '../../core/wsl-manager'
import { isInternalWslDistro } from '../../core/shell-catalog'

export interface RuntimeIpcDeps {
  /** Settles once the login shell's PATH is in process.env. */
  loginPathReady: Promise<void>
  /** The installs in flight, one per command. index.ts aborts what is left
   *  of them at quit. */
  dependencyInstalls: Map<PreflightCommand, AbortController>
}

// #179: moved out of src/main/index.ts unchanged: the runtime preflight, the
// dependency installs, and WSL.
export function registerRuntimeIpc(ipcMain: IpcMain, deps: RuntimeIpcDeps): void {
  // Wait for the login shell's PATH (login-path.ts): a Dock-launched app starts
  // with a minimal PATH, and probing before it lands reports installed tools
  // (python3, curl, mitmdump in ~/.local/bin or /opt/homebrew/bin) as missing.
  // The PowerShell execution policy rides along rather than living in
  // runPreflight: that function is documented as spawning nothing, so it stays
  // safe to call from the main thread on every onboarding render. This handler
  // is already async, and the probe is the one question on Windows whose
  // answer cannot be read off the filesystem.
  ipcMain.handle('runtime:preflight', async () => {
    await deps.loginPathReady
    // #175: the screenshot permission rides along, so the first-run page can
    // say it before the first capture comes back with the wallpaper only.
    const result = { ...runPreflight(), screenRecording: currentScreenRecording() }
    const shell = result.platform === 'win32' ? result.shell?.name : null
    return shell ? { ...result, powershell: await readExecutionPolicy(shell) } : result
  })
  // The operator's PATH has to be resolved first, or uv/brew installed outside
  // launchd's minimal PATH are invisible and the install ENOENTs.
  // An install changes what is on PATH, and `commandExists` caches a miss for
  // the session — so without this a mitmdump installed from the first-run card
  // stayed "not installed" in the health row while the proxy ran it (#254).
  ipcMain.handle('runtime:install', async (e, id: PreflightCommand) => {
    if (deps.dependencyInstalls.has(id)) return { success: false, message: `An installation for ${id} is already running` }
    const controller = new AbortController()
    deps.dependencyInstalls.set(id, controller)
    const cancelOwned = (): void => controller.abort()
    // A renderer reload does not run React unmount cleanup. Never leave a
    // hidden installer behind when its requesting frame reloads or crashes.
    e.sender.once('did-start-loading', cancelOwned)
    e.sender.once('destroyed', cancelOwned)
    e.sender.once('render-process-gone', cancelOwned)
    try {
      await deps.loginPathReady
      return await installDependency(id, { signal: controller.signal })
    } finally {
      e.sender.removeListener('did-start-loading', cancelOwned)
      e.sender.removeListener('destroyed', cancelOwned)
      e.sender.removeListener('render-process-gone', cancelOwned)
      if (deps.dependencyInstalls.get(id) === controller) deps.dependencyInstalls.delete(id)
      invalidateHooksCache(); invalidateHooksDetectCache()
    }
  })
  ipcMain.handle('runtime:cancelInstall', (_e, id: PreflightCommand) => {
    const controller = deps.dependencyInstalls.get(id)
    if (!controller) return false
    controller.abort()
    return true
  })

  // --- WSL ---
  // What Settings and first run show: not Docker Desktop's plumbing (#101).
  // The full list stays in wsl-manager, where removal walks every distro.
  ipcMain.handle('wsl:listDistros', async () => (await listWslDistros()).filter((d) => !isInternalWslDistro(d.name)))
  ipcMain.handle('wsl:getNetworkMode', () => getNetworkMode())
  ipcMain.handle('wsl:installHook', (_e, distro: string, shell: string) =>
    wslInstallHook(distro, shell as 'bash' | 'zsh'))
  ipcMain.handle('wsl:installPreview', (_e, distro: string, shell: string) =>
    wslPreviewHookInstall(distro, shell as 'bash' | 'zsh'))
  ipcMain.handle('wsl:uninstallHook', (_e, distro: string, shell: string) =>
    wslUninstallHook(distro, shell as 'bash' | 'zsh'))
  ipcMain.handle('wsl:runDiagnostics', (_e, distro: string) =>
    wslRunDiagnostics(distro))
}
