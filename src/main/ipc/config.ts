import path from 'path'
import { homedir } from 'os'
import { dialog, type BrowserWindow, type IpcMain } from 'electron'
import type { ConfigStore } from '../config-store'
import { loadConfig } from '../../core/config'
import { getProjectDir, type ProjectMeta } from '../../core/project-manager'
import { createOfficialAgentPluginManager } from '../../core/plugins/official-agents'
import { exportableProfile, writeProfileFile } from '../../core/profile-export'
import { readProfileFile } from '../../core/profile-file'
import type { ProfileImportResult } from '../../core/profile-import'
import { describeAgentSources } from '../services/agent-tailer'
import { listAgentSessions } from '../services/tailer-host'
import { causeBridgeStatus, setCauseBridge } from '../../core/agent-cause-bridge'
import { scanEnvironment } from '../../core/environment-scan'
import { detectHooksAsync } from '../../core/hooks-manager'
import { isOnPath } from '../../core/command-lookup'
import { resolveAgentCapture } from '../../core/agent-capture-policy'
import { listPlugins } from '../../core/plugins'
import { DEFAULT_PORT_PROBE } from '../services/port-holder'
import { isListening } from '../services/port-listening'
import { readOperatorPublicKey } from '../../core/signing'
import { keyFingerprint } from '../../core/signer-keys'
import { testMaskWords } from '../../core/mask-words'
import { stoppedOperatorPatterns } from '../../core/redaction'

export interface ConfigIpcDeps {
  getMainWindow: () => BrowserWindow | null
  openProject: () => Readonly<ProjectMeta> | null
  /** The open project's directory, or null when none is open. */
  openProjectDir: () => string | null
  configStore: Pick<ConfigStore, 'patch' | 'saveWhole'>
  /** The operator id the open project stamps rows with, or null. */
  openOperatorId: () => string | null
}

// #179: moved out of src/main/index.ts unchanged: the config read, patch and
// whole save, the AI source metadata, and the profile export and import.
export function registerConfigIpc(ipcMain: IpcMain, deps: ConfigIpcDeps): void {
  ipcMain.handle('config:get', () => {
    const dir = deps.openProjectDir()
    return dir ? loadConfig(dir) : null
  })

  // AI source metadata and shared hook exclusions. The folder picker itself
  // does not grant capture permission.
  ipcMain.handle('agents:sessions', () => listAgentSessions())
  // #15: the Claude Code cause bridge. Machine-wide (Claude Code's own
  // settings), so it is not part of any project's config.
  ipcMain.handle('agents:causeBridge', () => causeBridgeStatus())
  ipcMain.handle('agents:setCauseBridge', (_event, on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('Invalid cause bridge state')
    return setCauseBridge(on)
  })
  // The open project's config as the file says, or none without a project.
  const projectConfig = (): ReturnType<typeof loadConfig> | Record<string, never> => {
    const dir = deps.openProjectDir()
    return dir ? loadConfig(dir) : {}
  }
  ipcMain.handle('agents:sources', (_event, roots?: Record<string, string>) => {
    if (roots === undefined) return describeAgentSources(projectConfig())
    // Metadata-only preview of the unsaved form: directory existence is not permission.
    if (!roots || typeof roots !== 'object' || Array.isArray(roots) || Object.entries(roots).some(([kind, root]) => !createOfficialAgentPluginManager(path.join(homedir(), '.redlog', 'plugins')).list().some(p => p.agentKind === kind) || typeof root !== 'string' || !path.isAbsolute(root))) throw new Error('Invalid AI source directory')
    return describeAgentSources({ agentTailer: { sources: Object.fromEntries(Object.entries(roots).map(([kind, root]) => [kind, { sourceRoot: root }])) } })
  })
  // C2.1: what this machine already has that RedLog can record. Read-only:
  // hook detection, PATH lookups, one connect to 127.0.0.1:8080 and whether
  // the AI tools' directories exist. Nothing is installed or written.
  ipcMain.handle('environment:scan', () => {
    const config = projectConfig()
    return scanEnvironment({
      hooks: () => detectHooksAsync(),
      onPath: (cmd) => isOnPath(cmd),
      listening: (port) => isListening('127.0.0.1', port),
      holder: (port) => DEFAULT_PORT_PROBE.holder(port),
      agentSources: async () => describeAgentSources(config),
      agentConnected: async (id) => {
        const catalog = createOfficialAgentPluginManager(path.join(homedir(), '.redlog', 'plugins')).list()
        return resolveAgentCapture(config, catalog, listPlugins()).some((a) => a.agentKind === id)
      },
      loginShell: process.env.SHELL
    })
  })
  // Settings and the capture card: the fields the page changed, each with the
  // value it last saw (core/config-patch.ts). Validated here — the renderer is
  // not trusted to send a well-formed patch.
  // The mask-word test box: a dry run on the page's list, nothing stored.
  ipcMain.handle('redaction:testWords', (_e, text: unknown, words: unknown) =>
    testMaskWords(typeof text === 'string' ? text : '', Array.isArray(words) ? words : []))
  // The operator's own patterns that live capture stopped this session.
  ipcMain.handle('redaction:stopped', () => stoppedOperatorPatterns())
  // Settings, About: the fingerprint of this machine's signing key for the
  // open project's operator id. Reads only; a key is never created here.
  ipcMain.handle('operator:signingKey', () => {
    const operatorId = deps.openOperatorId()
    if (!operatorId) return { operatorId: null, fingerprint: null }
    const publicKey = readOperatorPublicKey(operatorId)
    return { operatorId, fingerprint: publicKey ? keyFingerprint(publicKey) : null }
  })
  ipcMain.handle('config:patch', (_e, patch: unknown) => deps.configStore.patch(patch))
  // The whole-object save. No renderer page uses it any more; the e2e suite
  // sets its fixtures through it. Same validation, write and apply as a patch.
  ipcMain.handle('config:save', (_e, newConfig: unknown, opts?: { expectProjectId?: string }) =>
    deps.configStore.saveWhole(newConfig, opts))
  // --- Config Profile Export/Import ---
  ipcMain.handle('config:exportProfile', async () => {
    const project = deps.openProject()
    if (!project) return null
    const projectDir = getProjectDir(project)
    const profile = exportableProfile(loadConfig(projectDir))
    const result = await dialog.showSaveDialog(deps.getMainWindow()!, {
      defaultPath: `redlog-profile-${project.name.replace(/[^a-z0-9]/gi, '-')}.yaml`,
      filters: [
        { name: 'REDLOG Profile', extensions: ['yaml', 'yml'] },
        { name: 'JSON', extensions: ['json'] }
      ]
    })
    if (result.canceled || !result.filePath) return null
    writeProfileFile(result.filePath, profile)
    return result.filePath
  })

  ipcMain.handle('config:importProfile', async (_e, opts?: { scopeOnly?: unknown }) => {
    const scopeOnly = opts?.scopeOnly === true
    const result = await dialog.showOpenDialog(deps.getMainWindow()!, {
      filters: [
        { name: scopeOnly ? 'Burp or Caido scope' : 'RedLog profile, Burp or Caido scope', extensions: ['yaml', 'yml', 'json'] }
      ],
      properties: ['openFile']
    })
    // Cancelling is its own answer. It used to share `null` with a file that
    // could not be read, so the operator got no reason for either (#297).
    if (result.canceled || !result.filePaths[0]) return { status: 'cancelled' } satisfies ProfileImportResult
    return readProfileFile(result.filePaths[0], { scopeOnly })
  })
}
