// The Claude Code cause bridge (#15): which hooks it adds to Claude Code's
// settings, how it knows they are there, and how it takes them out.
//
// Off until the operator turns it on. Turned on, Claude Code runs
// hooks/redlog-agent-cause.sh at session start, before and after each Bash
// tool call, at the end of a turn and at the end of a session. The script
// never prints and always exits 0, so the agent is never blocked, its input is
// never changed and nothing enters its context. What it does is export
// REDLOG_CAUSE_ID (the tool_use_id) in the Bash command's own shell, which
// RedLog's shell producers record as `agent_cause` (hooks/shell-common.sh).
//
// Only Claude Code: it is the agent whose hooks can reach the Bash tool's
// shell (CLAUDE_ENV_FILE). Not on Windows: Claude Code does not run that file
// for PowerShell, and the Git Bash path is not verified (#163).
//
// An entry is RedLog's when its command is exactly one this module writes, the
// rule hooks-manager keeps for its own Claude Code hook (#499): nothing the
// operator wrote is matched by a substring, so removal cannot take it.

import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { shippedFile } from './shipped-file'

export const CAUSE_SCRIPT = 'redlog-agent-cause.sh'
export const CAUSE_ENV_SCRIPT = 'redlog-agent-cause-env.sh'

type Step = 'session-start' | 'pre' | 'done' | 'stop' | 'end'

/** Each hook the bridge needs: the Claude Code event, its matcher, the step
 *  the script takes, and whether Claude Code waits for it. Only two are
 *  waited for: the env line must exist before the first Bash command, and a
 *  call's mark before its shell starts. Each takes a few milliseconds. */
const ENTRIES: ReadonlyArray<{ event: string; matcher?: string; step: Step; async: boolean }> = [
  { event: 'SessionStart', step: 'session-start', async: false },
  { event: 'PreToolUse', matcher: 'Bash', step: 'pre', async: false },
  { event: 'PostToolUse', matcher: 'Bash', step: 'done', async: true },
  { event: 'PostToolUseFailure', matcher: 'Bash', step: 'done', async: true },
  { event: 'PermissionDenied', matcher: 'Bash', step: 'done', async: true },
  { event: 'Stop', step: 'stop', async: true },
  { event: 'SessionEnd', step: 'end', async: true }
]

type HookCommand = { type?: unknown; command?: unknown; [key: string]: unknown }
type HookGroup = { matcher?: unknown; hooks?: unknown; [key: string]: unknown }
export type ClaudeSettings = Record<string, unknown>

/** The command line for one step. Single-quoted, so a path with a space is one
 *  word; a path with a single quote is refused rather than escaped. */
export function causeCommand(script: string, step: Step): string {
  if (script.includes("'")) throw new Error(`Refused: the path ${script} contains a single quote`)
  return `sh '${script}' ${step}`
}

function ourCommands(script: string): Set<string> {
  return new Set(ENTRIES.map((entry) => causeCommand(script, entry.step)))
}

function groupsOf(settings: ClaudeSettings, event: string): HookGroup[] {
  const hooks = settings.hooks
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return []
  const groups = (hooks as Record<string, unknown>)[event]
  return Array.isArray(groups) ? groups.filter((g): g is HookGroup => !!g && typeof g === 'object') : []
}

function commandsOf(group: HookGroup): HookCommand[] {
  return Array.isArray(group.hooks) ? group.hooks.filter((h): h is HookCommand => !!h && typeof h === 'object') : []
}

export type BridgeState = 'off' | 'on' | 'partial'

/** `on` when every entry is there as written; `partial` when some are (an
 *  operator edit, or an older layout), which turning it on again repairs. */
export function causeBridgeState(settings: ClaudeSettings, script: string): BridgeState {
  let found = 0
  for (const entry of ENTRIES) {
    const command = causeCommand(script, entry.step)
    if (groupsOf(settings, entry.event).some((g) => commandsOf(g).some((h) => h.command === command))) found++
  }
  return found === 0 ? 'off' : found === ENTRIES.length ? 'on' : 'partial'
}

/** `settings` without any entry this bridge writes, under any event. Groups
 *  left empty by that go too; everything else is kept as it was. */
export function withoutCauseHooks(settings: ClaudeSettings, script: string): ClaudeSettings {
  const ours = ourCommands(script)
  const hooks = settings.hooks
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return settings
  const nextHooks: Record<string, unknown> = {}
  for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) { nextHooks[event] = groups; continue }
    const kept: unknown[] = []
    let changed = false
    for (const group of groups) {
      if (!group || typeof group !== 'object' || !Array.isArray((group as HookGroup).hooks)) { kept.push(group); continue }
      const commands = (group as HookGroup).hooks as unknown[]
      const rest = commands.filter((h) => !(h && typeof h === 'object' && ours.has((h as HookCommand).command as string)))
      if (rest.length === commands.length) { kept.push(group); continue }
      changed = true
      if (rest.length > 0) kept.push({ ...(group as HookGroup), hooks: rest })
    }
    if (changed && kept.length === 0) continue
    nextHooks[event] = changed ? kept : groups
  }
  return { ...settings, hooks: nextHooks }
}

/** `settings` with the bridge's entries, each once, after any the operator
 *  has. Claude Code runs matching hooks in parallel, so the position does
 *  not change what another hook sees. */
export function withCauseHooks(settings: ClaudeSettings, script: string): ClaudeSettings {
  const base = withoutCauseHooks(settings, script)
  const hooks = base.hooks && typeof base.hooks === 'object' && !Array.isArray(base.hooks)
    ? { ...(base.hooks as Record<string, unknown>) } : {}
  for (const entry of ENTRIES) {
    const existing = Array.isArray(hooks[entry.event]) ? hooks[entry.event] as unknown[] : []
    const command: Record<string, unknown> = { type: 'command', command: causeCommand(script, entry.step), timeout: 5 }
    if (entry.async) command.async = true
    hooks[entry.event] = [...existing, { ...(entry.matcher ? { matcher: entry.matcher } : {}), hooks: [command] }]
  }
  return { ...base, hooks }
}

// --- The files ---

/** Where Claude Code keeps its user settings. */
export function claudeSettingsPath(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const dir = env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : path.join(home, '.claude')
  return path.join(dir, 'settings.json')
}

/** Where the installed copy of the scripts lives: beside RedLog's other
 *  installed hooks, so an update of RedLog refreshes it in place. */
export function installedCauseDir(home: string = os.homedir()): string {
  return path.join(home, '.redlog', 'agent-cause')
}

export interface CauseBridgeStatus {
  supported: boolean
  state: BridgeState
  settingsPath: string
  /** Why the settings could not be read, when they could not. */
  error?: string
}

function parseSettings(file: string, text: string | null): ClaudeSettings {
  if (text === null) return {}
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
  return parsed as ClaudeSettings
}

function readText(file: string): string | null {
  try { return fs.readFileSync(file, 'utf-8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

function readSettings(file: string): ClaudeSettings {
  return parseSettings(file, readText(file))
}

/** Change Claude Code's settings by `change`, so Claude Code never reads half
 *  a file and RedLog never writes over an edit it did not see (security
 *  review of #354):
 *  - a symlinked file (a dotfiles checkout) is written at its real path, and
 *    the link stays;
 *  - the new text is written beside the real file, in a file only this call
 *    can have created (`wx`), keeping the file's mode, then renamed over it;
 *  - just before the rename the file is read again, and if it changed (Claude
 *    Code, or the operator, wrote it meanwhile) the change is worked out again
 *    from the new text, up to three times;
 *  - the temporary file never outlives a failure.
 *  True when the file was written. */
function updateSettings(file: string, change: (settings: ClaudeSettings) => ClaudeSettings): boolean {
  for (let attempt = 0; attempt < 3; attempt++) {
    let real = file
    try { real = fs.realpathSync(file) } catch { /* not there yet: written where it is asked for */ }
    const before = readText(real)
    const settings = parseSettings(file, before)
    const next = change(settings)
    if (JSON.stringify(next) === JSON.stringify(settings)) return false
    fs.mkdirSync(path.dirname(real), { recursive: true })
    const mode = before !== null ? fs.statSync(real).mode & 0o777 : 0o600
    const tmp = `${real}.redlog-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode, flag: 'wx' })
      if (readText(real) !== before) { fs.rmSync(tmp, { force: true }); continue }
      fs.renameSync(tmp, real)
      return true
    } catch (e) {
      fs.rmSync(tmp, { force: true })
      throw e
    }
  }
  throw new Error(`${file} kept changing while RedLog was writing it; nothing was changed`)
}

export interface BridgePaths {
  settingsPath: string
  installDir: string
  hooksDir: string
  platform: NodeJS.Platform
  /** `~/.claude/settings.json` whatever CLAUDE_CONFIG_DIR says, looked at
   *  too when the bridge is removed. Left out where a test sets the paths. */
  homeSettingsPath?: string
}

function defaultPaths(): BridgePaths {
  return {
    settingsPath: claudeSettingsPath(),
    installDir: installedCauseDir(),
    hooksDir: path.dirname(shippedFile(__dirname, path.join('hooks', CAUSE_SCRIPT))),
    platform: process.platform,
    homeSettingsPath: path.join(os.homedir(), '.claude', 'settings.json')
  }
}

/** Which settings file the bridge was last written to, beside its scripts
 *  (security review of #354): the path at removal may not be the one at
 *  install, as a Finder-launched app does not see the shell's
 *  CLAUDE_CONFIG_DIR. */
function markerFile(paths: BridgePaths): string {
  return path.join(paths.installDir, 'settings-path')
}

/** Every settings file the bridge may be in: the recorded one, the one
 *  CLAUDE_CONFIG_DIR names now, and the home default. */
/** The recorded settings file, if the record names one: an absolute path to
 *  a file called settings.json. Anything else in the record is ignored, so it
 *  can never point removal at another file. */
function recordedSettings(paths: BridgePaths): string | null {
  let text: string
  try { text = fs.readFileSync(markerFile(paths), 'utf-8').trim() } catch { return null }
  return path.isAbsolute(text) && path.basename(text) === 'settings.json' ? text : null
}

function settingsCandidates(paths: BridgePaths): string[] {
  const out: string[] = []
  const add = (p: string | null | undefined): void => { if (p && path.isAbsolute(p) && !out.includes(p)) out.push(p) }
  add(recordedSettings(paths))
  add(paths.settingsPath)
  add(paths.homeSettingsPath)
  return out
}

export function causeBridgeStatus(paths: BridgePaths = defaultPaths()): CauseBridgeStatus {
  const supported = paths.platform !== 'win32'
  const script = path.join(paths.installDir, CAUSE_SCRIPT)
  try {
    return { supported, state: causeBridgeState(readSettings(paths.settingsPath), script), settingsPath: paths.settingsPath }
  } catch (e) {
    return { supported, state: 'off', settingsPath: paths.settingsPath, error: (e as Error).message }
  }
}

function copyScripts(paths: BridgePaths): boolean {
  let changed = false
  fs.mkdirSync(paths.installDir, { recursive: true, mode: 0o700 })
  for (const name of [CAUSE_SCRIPT, CAUSE_ENV_SCRIPT]) {
    const from = path.join(paths.hooksDir, name), to = path.join(paths.installDir, name)
    const text = fs.readFileSync(from)
    if (fs.existsSync(to) && fs.readFileSync(to).equals(text)) continue
    fs.writeFileSync(`${to}.tmp`, text, { mode: 0o700 })
    fs.renameSync(`${to}.tmp`, to)
    changed = true
  }
  return changed
}

/** At launch: an upgrade of RedLog brings new scripts, and a bridge that is
 *  on runs the installed copy. Off, nothing is written. */
export function refreshCauseScripts(paths: BridgePaths = defaultPaths()): boolean {
  if (paths.platform === 'win32' || causeBridgeStatus(paths).state === 'off') return false
  return copyScripts(paths)
}

/** Copy the scripts into place, then add the entries. A settings file that
 *  is not JSON is left alone and the reason returned. */
export function setCauseBridge(on: boolean, paths: BridgePaths = defaultPaths()): CauseBridgeStatus {
  const script = path.join(paths.installDir, CAUSE_SCRIPT)
  if (on) {
    if (paths.platform === 'win32') throw new Error('The cause bridge is not available on Windows yet.')
    copyScripts(paths)
  }
  if (on) {
    updateSettings(paths.settingsPath, (settings) => withCauseHooks(settings, script))
    fs.writeFileSync(markerFile(paths), `${paths.settingsPath}\n`, { mode: 0o600 })
  } else {
    updateSettings(paths.settingsPath, (settings) => withoutCauseHooks(settings, script))
  }
  // The scripts stay after removal: a session already running still sources
  // the env script, and the line it sources checks the file exists first.
  return causeBridgeStatus(paths)
}

/** The id Restore and the uninstaller report the bridge under (#294). */
export const CAUSE_BRIDGE_ID = 'agent-cause-bridge'

/** What the bridge has left on this machine: the settings files that hold
 *  its entries, the ones that may (see mayHold), and the directory of its
 *  scripts. */
export interface CauseBridgeFootprint {
  files: string[]
  /** Not JSON: left as it was. */
  unreadable: string[]
  /** RedLog could not read or write it (permission denied, or it kept
   *  changing while RedLog wrote it), with the reason. */
  failed: CauseBridgeFailure[]
  scripts: string | null
}

export interface CauseBridgeFailure { file: string; reason: string }

function isNotJson(e: unknown): boolean {
  return e instanceof SyntaxError || (e instanceof Error && e.message.endsWith('is not a JSON object'))
}

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Whether a settings file RedLog cannot read may hold the bridge: it is the
 *  file the record names, or, with no record (the bridge was turned on before
 *  RedLog kept one), the scripts are installed and it is one the bridge may
 *  be in. A file the bridge was never written to is not named. */
function mayHold(paths: BridgePaths): (file: string) => boolean {
  const recorded = recordedSettings(paths)
  const installed = fs.existsSync(path.join(paths.installDir, CAUSE_SCRIPT))
  return (file) => recorded !== null ? file === recorded : installed
}

export function causeBridgeFootprint(paths: BridgePaths = defaultPaths()): CauseBridgeFootprint {
  const script = path.join(paths.installDir, CAUSE_SCRIPT)
  const may = mayHold(paths)
  const files: string[] = [], unreadable: string[] = [], failed: CauseBridgeFailure[] = []
  for (const file of settingsCandidates(paths)) {
    try {
      if (causeBridgeState(readSettings(file), script) !== 'off') files.push(file)
    } catch (e) {
      if (!may(file)) continue
      if (isNotJson(e)) unreadable.push(file)
      else failed.push({ file, reason: reasonOf(e) })
    }
  }
  return { files, unreadable, failed, scripts: fs.existsSync(paths.installDir) ? paths.installDir : null }
}

/** Restore and the uninstaller's `--remove-hooks` run: take the bridge's
 *  entries out of every settings file it may be in, as turning it off does,
 *  and only those (an entry is RedLog's when its command is exactly one this
 *  module writes). A file that is not JSON is left as it was and returned in
 *  `unreadable`; one RedLog could not read or write goes in `failed`, with
 *  the reason. The bridge may still be on in either. The record of where the
 *  bridge was written goes once every file is dealt with; the scripts stay, as they
 *  do when it is turned off (the uninstaller removes them, uninstall-cleanup). */
export interface CauseBridgeRemoval { removed: string[]; unreadable: string[]; failed: CauseBridgeFailure[] }

export function removeCauseBridgeHooks(paths: BridgePaths = defaultPaths()): CauseBridgeRemoval {
  const script = path.join(paths.installDir, CAUSE_SCRIPT)
  const may = mayHold(paths)
  const removed: string[] = [], unreadable: string[] = [], failed: CauseBridgeFailure[] = []
  for (const file of settingsCandidates(paths)) {
    let holds: boolean
    try {
      holds = causeBridgeState(readSettings(file), script) !== 'off'
    } catch (e) {
      if (!may(file)) continue
      if (isNotJson(e)) unreadable.push(file)
      else failed.push({ file, reason: reasonOf(e) })
      continue
    }
    if (!holds) continue
    // The file holds the bridge, so a write that fails is always reported.
    try {
      updateSettings(file, (settings) => withoutCauseHooks(settings, script))
      removed.push(file)
    } catch (e) {
      if (isNotJson(e)) unreadable.push(file)
      else failed.push({ file, reason: reasonOf(e) })
    }
  }
  if (unreadable.length === 0 && failed.length === 0) fs.rmSync(markerFile(paths), { force: true })
  return { removed, unreadable, failed }
}
