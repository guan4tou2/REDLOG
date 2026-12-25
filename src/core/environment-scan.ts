// C2.1 (MASTER-BACKLOG, #177 core): what this machine already has that RedLog
// can record, found without changing anything.
//
// Read-only by construction. Every probe is a lookup: a hook's own detection
// (the rc lines it would write, read back), a command on PATH, one TCP connect
// to 127.0.0.1:8080 that sends nothing, and whether an AI tool's transcript
// directory exists. Nothing is installed, written or started here; each item
// only says which existing flow sets it up (the shell hook's one-click install
// with its diff preview, the Browser page's upstream proxy, the AI tool's own
// row), and the renderer opens that flow.
//
// It runs when the operator opens the list or asks for a rescan, never on a
// timer.
//
// Each probe answers on its own. One that throws is `unknown` with a reason,
// and the others still answer: a scan is never all-or-nothing.

export type EnvironmentItemId = 'shell' | 'tmux' | 'proxy-8080' | 'claude-code' | 'codex'

/** `found`: present, and RedLog's capture for it is not set up.
 *  `set-up`: present, and RedLog's capture for it is set up. Never "verified":
 *  only a real event from it says it records, and the scan reads none.
 *  `absent`: not on this machine (or not in this session's PATH).
 *  `unknown`: the probe failed; `error` says why. */
export type EnvironmentState = 'found' | 'set-up' | 'absent' | 'unknown'

/** Where the existing flow for an item lives. A navigation target
 *  (lib/navigation.ts) the renderer opens as it is. */
export type EnvironmentAction = 'settings/hooks' | 'settings/browser' | 'settings/agents'

export interface EnvironmentItem {
  id: EnvironmentItemId
  state: EnvironmentState
  /** Shell hooks: the shells found, each with whether its hook is on. */
  shells?: Array<{ id: string; name: string; installed: boolean }>
  /** The login shell's name ($SHELL's last part), when there is one. */
  loginShell?: string
  /** Port 8080: the process listening, when the system says. */
  holder?: string
  /** An AI tool: the transcript directory that was looked for. */
  root?: string
  /** `unknown` only: the probe's error, one line. */
  error?: string
  action: EnvironmentAction | null
}

export interface EnvironmentScan {
  checkedAt: number
  items: EnvironmentItem[]
}

export interface ShellHookInfo {
  id: string
  name: string
  agentType: string
  builtin: boolean
  available: boolean
  installed: boolean
}

export interface EnvironmentProbes {
  /** The capture hooks as Settings reads them (hooks-manager detectHooksAsync). */
  hooks: () => Promise<ShellHookInfo[]>
  onPath: (cmd: string) => boolean
  /** True when something accepts a TCP connection at 127.0.0.1:port. */
  listening: (port: number) => Promise<boolean>
  /** The process holding a port, or null (port-holder.ts findHolder). */
  holder: (port: number) => Promise<string | null>
  /** The AI tools RedLog has an official integration for, and whether each
   *  one's transcript directory exists (agent-tailer describeAgentSources). */
  agentSources: () => Promise<Array<{ id: string; root: string; detected: boolean }>>
  /** Whether the AI tool's capture is installed and on for this project. */
  agentConnected?: (id: string) => Promise<boolean>
  loginShell?: string
  now?: () => number
}

/** Burp Suite's and Caido's default listener. */
export const UPSTREAM_PORT = 8080
const AGENT_ITEMS: ReadonlyArray<'claude-code' | 'codex'> = ['claude-code', 'codex']

function oneLine(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  return text.split('\n')[0].slice(0, 200)
}

async function settle(id: EnvironmentItemId, action: EnvironmentAction | null, probe: () => Promise<EnvironmentItem>): Promise<EnvironmentItem> {
  try {
    return await probe()
  } catch (e) {
    return { id, state: 'unknown', error: oneLine(e), action }
  }
}

export async function scanEnvironment(probes: EnvironmentProbes): Promise<EnvironmentScan> {
  const now = probes.now ?? Date.now
  const loginShell = probes.loginShell ? probes.loginShell.split(/[\\/]/).pop() || undefined : undefined
  const shell = settle('shell', 'settings/hooks', async () => {
    const shells = (await probes.hooks())
      .filter((h) => h.builtin && h.agentType === 'shell' && h.available)
      .map((h) => ({ id: h.id, name: h.name, installed: h.installed }))
    const state: EnvironmentState = shells.length === 0 ? 'absent' : shells.some((s) => s.installed) ? 'set-up' : 'found'
    return { id: 'shell', state, shells, ...(loginShell ? { loginShell } : {}), action: 'settings/hooks' }
  })
  const tmux = settle('tmux', 'settings/hooks', async () => ({
    id: 'tmux', state: probes.onPath('tmux') ? 'found' : 'absent', action: 'settings/hooks'
  }))
  const proxy = settle('proxy-8080', 'settings/browser', async () => {
    if (!(await probes.listening(UPSTREAM_PORT))) return { id: 'proxy-8080', state: 'absent', action: 'settings/browser' }
    // The holder is a nicety: a listener with no name is still a listener.
    const holder = await probes.holder(UPSTREAM_PORT).catch(() => null)
    return { id: 'proxy-8080', state: 'found', ...(holder ? { holder } : {}), action: 'settings/browser' }
  })
  const sources = probes.agentSources().then((list) => ({ list }), (e: unknown) => ({ error: oneLine(e) }))
  const agentItems = AGENT_ITEMS.map((id) => settle(id, 'settings/agents', async () => {
    const read = await sources
    if ('error' in read) return { id, state: 'unknown', error: read.error, action: 'settings/agents' }
    const source = read.list.find((s) => s.id === id)
    if (!source || !source.detected) return { id, state: 'absent', ...(source ? { root: source.root } : {}), action: 'settings/agents' }
    const connected = probes.agentConnected ? await probes.agentConnected(id) : false
    return { id, state: connected ? 'set-up' : 'found', root: source.root, action: 'settings/agents' }
  }))
  const items = await Promise.all([shell, tmux, proxy, ...agentItems])
  return { checkedAt: now(), items }
}
