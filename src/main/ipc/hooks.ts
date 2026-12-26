import { dialog, type BrowserWindow } from 'electron'
import type { ProjectContext } from '../../core/project-runtime'
import { debugLog } from '../../core/debug-log'
import { insertEvent } from '../../core/db/events'
import { eventBus } from '../../core/event-bus'
import { detectHooksAsync, getCachedHooks, invalidateHooksCache as invalidateHooksDetectCache, installHook, localFootprint, restoreLocalFootprint, previewHookInstall, removeRetiredHookLines, uninstallHook } from '../../core/hooks-manager'
import { invalidateHooksCache } from '../../core/capture-health'
import { readTerminalMode, readClassOverlay, readTerminalApp, writeTerminalApp } from '../../core/terminal-enrollment'
import { compileClassPolicy, knownProfiles } from '../../core/terminal-class'
import { readContributedProfiles } from '../../core/terminal-profiles'
import { readHookConfig, saveHookConfig } from '../services/hook-config'
import { CaInstallLedger, installSystemCa, isSha1, readCaCert, removeSystemCa, storeFor } from '../services/system-ca-installer'
import { writeFileSync } from 'node:fs'
import type { GatedIpc } from './gate'

export interface HooksIpcDeps {
  getMainWindow: () => BrowserWindow | null
  /** The open project's context, or null: an install or removal is audited
   *  into its chain. */
  currentProject: () => ProjectContext | null
  /** Live-reconfigures the open project after the hook exclusions changed. */
  reapplyHookConfig: () => void
  /** Where the record of RedLog's system CA installs lives (userData). */
  userDataDir: string
}

// #179: moved out of src/main/index.ts unchanged: shell hook detection,
// install and removal (each audited), the terminal policy, the hook
// exclusions, and the local footprint.
export function registerHooksIpc(ipc: GatedIpc, deps: HooksIpcDeps): void {
  ipc.handle('hookConfig:get', () => readHookConfig())
  ipc.handle('hookConfig:save', (_e, cfg: { excludedPaths?: string[] }) => {
    try {
      // Live-reconfigure the tailer so the new gate takes effect immediately
      saveHookConfig(cfg)
      deps.reapplyHookConfig()
      return true
    } catch { return false }
  })
  // Native folder picker for the Settings UI — text input is fine but a
  // real picker matches how operators actually pick engagement folders.
  ipc.handle('hookConfig:pickPath', async (_e, title?: unknown) => {
    const win = deps.getMainWindow()
    if (!win) return null
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      title: typeof title === 'string' && title.trim() ? title.slice(0, 120) : 'Pick a folder'
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  // --- Hooks ---
  ipc.handle('hooks:detect', async () => {
    const cached = getCachedHooks()
    if (cached) {
      detectHooksAsync().catch(() => {})
      return cached
    }
    return detectHooksAsync()
  })

  // Spec 052 T034. Settings shows what the SHELL will do — the machine's mode
  // and the effective class lists, defaults with the operator's `redlog class`
  // edits on top. Read on demand rather than cached: `redlog mode manual`
  // happens in a terminal RedLog knows nothing about, and a panel showing a
  // stale `auto` is worse than one showing nothing.
  // `profiles` are the ones the compiler read, so a card can name the tool a
  // mode came from; one read of the snapshot serves both.
  ipc.handle('hooks:terminalPolicy', () => {
    const contributed = readContributedProfiles()
    return {
      mode: readTerminalMode(),
      app: readTerminalApp(),
      ...compileClassPolicy(readClassOverlay(), undefined, contributed),
      profiles: knownProfiles(undefined, contributed)
    }
  })

  ipc.handle('hooks:setTerminalApp', (_e, value: unknown) => writeTerminalApp(value))
  // Installing or removing a capture hook changes what the record contains
  // from then on, so the record says when it happened.
  const auditHookChange = (hookId: string, installed: boolean, r: { success: boolean; message: string }, what: 'installed' | 'retiredLine' = 'installed'): void => {
    debugLog('hooks', what === 'retiredLine' ? 'remove-retired-line' : installed ? 'install' : 'uninstall', `id=${hookId} success=${r.success}`)
    const open = deps.currentProject()
    if (!r.success || !open) return
    try {
      const ev = insertEvent('system', {
        subtype: 'config_changed',
        changed: { [`hook.${hookId}.${what}`]: { from: !installed, to: installed } },
        description: r.message
      }, open)
      if (ev) eventBus.publish(ev)
    } catch { /* additive */ }
  }
  ipc.handle('hooks:install', (_e, hookId: string) => {
    invalidateHooksCache(); invalidateHooksDetectCache()
    const r = installHook(hookId)
    auditHookChange(hookId, true, r)
    return r
  })
  // A read: what install would add to which files. Nothing is written, so no
  // audit row and no cache to drop.
  ipc.handle('hooks:installPreview', (_e, hookId: string) => previewHookInstall(hookId))
  ipc.handle('hooks:uninstall', (_e, hookId: string) => {
    invalidateHooksCache(); invalidateHooksDetectCache()
    const r = uninstallHook(hookId)
    auditHookChange(hookId, false, r)
    return r
  })
  // #175: what RedLog changed on this machine, and the one click that takes
  // the hook lines back out. Each removal is audited as an uninstall is.
  // Path B: the system CA installs RedLog made are part of the footprint,
  // read from their ledger, each with its one-click removal.
  // Opened on first use, when userData is known to be a path.
  let ledger: CaInstallLedger | null = null
  const caLedger = (): CaInstallLedger => (ledger ??= new CaInstallLedger(deps.userDataDir))
  const withSystemCa = <T extends object>(fp: T): T & { systemCa: ReturnType<CaInstallLedger['list']>; systemCaStore: ReturnType<typeof storeFor> } =>
    ({ ...fp, systemCa: caLedger().list(), systemCaStore: storeFor(process.platform) })
  ipc.handle('local:footprint', () => withSystemCa(localFootprint()))
  ipc.handle('local:restore', () => {
    invalidateHooksCache(); invalidateHooksDetectCache()
    const r = restoreLocalFootprint()
    for (const id of r.removed) auditHookChange(id, false, { success: true, message: 'removed by Restore in Settings' })
    return { ...r, footprint: withSystemCa(r.footprint) }
  })
  // The SHA-1 comes from the renderer: checked before it reaches a log line
  // or a command.
  ipc.handle('local:caInstall', async (_e, sha1: unknown) => {
    if (!isSha1(sha1)) return { ok: false, reason: 'changed' }
    const r = await installSystemCa(caLedger(), sha1)
    debugLog('host-changes', `system CA install ${sha1.toUpperCase()}: ${r.ok ? 'installed' : r.reason}`)
    return r
  })
  ipc.handle('local:caRemove', async (_e, sha1: unknown) => {
    if (!isSha1(sha1)) return { ok: false, reason: 'not-recorded' }
    const r = await removeSystemCa(caLedger(), sha1)
    debugLog('host-changes', `system CA remove ${sha1.toUpperCase()}: ${r.ok ? 'removed' : r.reason}`)
    return r
  })
  // The CA as a .pem, for a browser that keeps its own trust store (Firefox)
  // or a machine where RedLog does not install it (Linux).
  ipc.handle('local:caExport', async () => {
    // One certificate, re-encoded by Node: never the file as it lies on disk,
    // which could carry a second certificate or a private key.
    const ca = readCaCert()
    if (!ca) return { ok: false, reason: 'no-ca' }
    const win = deps.getMainWindow()
    const options = { defaultPath: 'redlog-capture-ca.pem', filters: [{ name: 'PEM certificate', extensions: ['pem'] }] }
    const chosen = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (chosen.canceled || !chosen.filePath) return { ok: false, reason: 'cancelled' }
    try { writeFileSync(chosen.filePath, ca.pem); return { ok: true, path: chosen.filePath } }
    catch (e) { return { ok: false, reason: 'failed', error: e instanceof Error ? e.message : String(e) } }
  })
  // #879. Recorded when a file was rewritten: the copy the line names may
  // still be on disk and loading, and then this ends what it was sending.
  ipc.handle('hooks:removeRetiredLines', (_e, hookId: string) => {
    invalidateHooksCache(); invalidateHooksDetectCache()
    const r = removeRetiredHookLines(hookId)
    auditHookChange(hookId, false, { success: r.changed.length > 0, message: r.message }, 'retiredLine')
    return r
  })
}
