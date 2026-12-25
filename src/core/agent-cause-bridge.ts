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
  return withoutCommands(settings, ourCommands(script))
}

function withoutCommands(settings: ClaudeSettings, ours: Set<string>): ClaudeSettings {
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

// --- The scope guard ---
//
// A second, separate opt-in on the same row: a synchronous PreToolUse hook
// that asks RedLog whether a Bash or WebFetch call's target is in scope and
// refuses it when it is not (hooks/redlog-agent-guard.sh). Off, nothing is
// written and nothing is blocked. `open` lets a call run when RedLog does not
// answer; `strict` refuses it. Independent of the cause bridge: either can be
// on without the other.

export const GUARD_SCRIPT = 'redlog-agent-guard.sh'
export type GuardMode = 'off' | 'open' | 'strict'
/** The tools whose input names a network target the tailer can read. */
export const GUARD_MATCHER = 'Bash|WebFetch'

/** What strict mode tells the agent when the script itself could not run.
 *  Claude Code blocks a PreToolUse call on exit 2 and hands it stderr. */
const GUARD_COULD_NOT_RUN = 'RedLog scope guard: the guard script could not run, and the operator set the guard to block when it cannot check. The call was not run.'

/** The hook command. In strict mode a script that cannot run at all (bash or
 *  the script missing, bash failing) still blocks: anything but the script's
 *  own exit 0 becomes exit 2. The script answers within its own 4 s
 *  deadline, under the entry's 5 s timeout, because a hook that times out
 *  lets the call run. */
export function guardCommand(script: string, mode: Exclude<GuardMode, 'off'>): string {
  if (script.includes("'")) throw new Error(`Refused: the path ${script} contains a single quote`)
  return mode === 'strict'
    ? `bash '${script}' pre strict || { echo '${GUARD_COULD_NOT_RUN}' >&2; exit 2; }`
    : `bash '${script}' pre`
}

/** Which guard entry the settings hold. Both at once (an operator edit) reads
 *  as strict, the one that blocks more. */
export function guardState(settings: ClaudeSettings, script: string): GuardMode {
  const has = (mode: Exclude<GuardMode, 'off'>): boolean => {
    const command = guardCommand(script, mode)
    return groupsOf(settings, 'PreToolUse').some((g) => commandsOf(g).some((h) => h.command === command))
  }
  return has('strict') ? 'strict' : has('open') ? 'open' : 'off'
}

/** `settings` with the guard in `mode`, after any hook the operator has. The
 *  timeout leaves a second over the script's own 4 s deadline; Claude Code
 *  waits for it. bash, not sh: the script uses bash's /dev/tcp. */
export function withGuard(settings: ClaudeSettings, script: string, mode: GuardMode): ClaudeSettings {
  const base = withoutCommands(settings, new Set([guardCommand(script, 'open'), guardCommand(script, 'strict')]))
  if (mode === 'off') return base
  const hooks = base.hooks && typeof base.hooks === 'object' && !Array.isArray(base.hooks)
    ? { ...(base.hooks as Record<string, unknown>) } : {}
  const existing = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse as unknown[] : []
  hooks.PreToolUse = [...existing, { matcher: GUARD_MATCHER, hooks: [{ type: 'command', command: guardCommand(script, mode), timeout: 5 }] }]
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
  /** The scope guard on the same settings file. */
  guard: GuardMode
  settingsPath: string
  /** Why the settings could not be read, when they could not. */
  error?: string
}

function readSettings(file: string): ClaudeSettings {
  if (!fs.existsSync(file)) return {}
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
  return parsed as ClaudeSettings
}

/** Written beside the file and renamed over it, keeping its mode, so Claude
 *  Code never reads half a file. */
function writeSettings(file: string, settings: ClaudeSettings): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600
  const tmp = `${file}.redlog-${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode })
  fs.renameSync(tmp, file)
}

export interface BridgePaths { settingsPath: string; installDir: string; hooksDir: string; platform: NodeJS.Platform }

function defaultPaths(): BridgePaths {
  return {
    settingsPath: claudeSettingsPath(),
    installDir: installedCauseDir(),
    hooksDir: path.dirname(shippedFile(__dirname, path.join('hooks', CAUSE_SCRIPT))),
    platform: process.platform
  }
}

export function causeBridgeStatus(paths: BridgePaths = defaultPaths()): CauseBridgeStatus {
  const supported = paths.platform !== 'win32'
  const script = path.join(paths.installDir, CAUSE_SCRIPT)
  const guard = path.join(paths.installDir, GUARD_SCRIPT)
  try {
    const settings = readSettings(paths.settingsPath)
    return { supported, state: causeBridgeState(settings, script), guard: guardState(settings, guard), settingsPath: paths.settingsPath }
  } catch (e) {
    return { supported, state: 'off', guard: 'off', settingsPath: paths.settingsPath, error: (e as Error).message }
  }
}

function copyScripts(paths: BridgePaths): boolean {
  let changed = false
  fs.mkdirSync(paths.installDir, { recursive: true, mode: 0o700 })
  for (const name of [CAUSE_SCRIPT, CAUSE_ENV_SCRIPT, GUARD_SCRIPT]) {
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
  const status = causeBridgeStatus(paths)
  if (paths.platform === 'win32' || (status.state === 'off' && status.guard === 'off')) return false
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
  const settings = readSettings(paths.settingsPath)
  const next = on ? withCauseHooks(settings, script) : withoutCauseHooks(settings, script)
  if (JSON.stringify(next) !== JSON.stringify(settings)) writeSettings(paths.settingsPath, next)
  // The scripts stay after removal: a session already running still sources
  // the env script, and the line it sources checks the file exists first.
  return causeBridgeStatus(paths)
}

/** Turn the scope guard to `mode`. A settings file that is not JSON is left
 *  alone and the reason returned, as for the bridge. */
export function setScopeGuard(mode: GuardMode, paths: BridgePaths = defaultPaths()): CauseBridgeStatus {
  if (mode !== 'off') {
    if (paths.platform === 'win32') throw new Error('The scope guard is not available on Windows yet.')
    copyScripts(paths)
  }
  const settings = readSettings(paths.settingsPath)
  const next = withGuard(settings, path.join(paths.installDir, GUARD_SCRIPT), mode)
  if (JSON.stringify(next) !== JSON.stringify(settings)) writeSettings(paths.settingsPath, next)
  return causeBridgeStatus(paths)
}
