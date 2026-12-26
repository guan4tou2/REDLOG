// #315 gap 3: every IPC channel is classified for a bundle view, and every
// deny channel is refused there before its handler runs.
//
// The register functions are found from source — every
// `export function register\w+Ipc` under src/main — and each one is run against
// a gate over a recording fake ipcMain, with stub contexts. A new register
// function is therefore run without anyone adding it here, and a channel it
// registers that the table does not name throws in this test before it can
// throw at a real startup.
//
// A register function that registers a channel only on some branch would not
// show it here, so the channel literals are also read from the source text and
// compared with the table in both directions.
import { describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

const { stub, menuTemplates, pending, electronSpies } = vi.hoisted(() => {
  // Anything: callable, constructible, every property is another stub. `then` is
  // absent so a stub is never taken for a promise.
  function stub(): unknown {
    const target = function () { /* stub */ }
    const handler: ProxyHandler<typeof target> = {
      get: (_t, key) => {
        if (key === 'then') return undefined
        if (key === Symbol.toPrimitive) return () => ''
        if (key === Symbol.iterator) return function* () { /* empty */ }
        return proxy
      },
      apply: () => proxy,
      construct: () => proxy as object
    }
    const proxy: unknown = new Proxy(target, handler)
    return proxy
  }

  const menuTemplates: unknown[][] = []
  const pending: Array<() => void> = []
  const electronSpies = {
    openExternal: vi.fn(), openPath: vi.fn(), showItemInFolder: vi.fn(),
    showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), send: vi.fn()
  }
  return { stub, menuTemplates, pending, electronSpies }
})

vi.mock('electron', () => {
  const s = stub() as Record<string, unknown>
  return {
    __esModule: true,
    default: s,
    app: s, BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
    clipboard: s, screen: s, systemPreferences: s, globalShortcut: s, nativeImage: s,
    powerMonitor: s, session: s, protocol: s, Tray: s, webContents: s, net: s, safeStorage: s, desktopCapturer: s,
    shell: { openExternal: electronSpies.openExternal, openPath: electronSpies.openPath, showItemInFolder: electronSpies.showItemInFolder },
    dialog: { showOpenDialog: electronSpies.showOpenDialog, showSaveDialog: electronSpies.showSaveDialog, showMessageBox: vi.fn() },
    Menu: {
      buildFromTemplate: (template: unknown[]) => {
        menuTemplates.push(template)
        return { popup: (opts: { callback?: () => void }) => { pending.push(() => opts.callback?.()) } }
      },
      setApplicationMenu: vi.fn()
    },
    ipcMain: {}
  }
})

import { createGatedIpc, VIEW_READ_ONLY } from '../src/main/ipc/gate'
import { IPC_VIEW_POLICY } from '../src/main/ipc/view-policy'

const ROOT = path.join(__dirname, '..')
const MAIN = path.join(ROOT, 'src', 'main')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}

const REGISTERS = walk(MAIN).flatMap((file) =>
  [...fs.readFileSync(file, 'utf8').matchAll(/export function (register\w+Ipc)\s*\(/g)].map((m) => ({ file, name: m[1] })))

type Fn = (...args: unknown[]) => unknown
interface Recorded { kind: 'invoke' | 'message'; fn: Fn; from: string }

async function registerAll(mode: 'live' | 'view') {
  const recorded = new Map<string, Recorded>()
  const log = vi.fn()
  let from = ''
  const put = (kind: Recorded['kind']) => (channel: string, fn: Fn) => {
    if (recorded.has(channel)) throw new Error(`${channel} registered twice (${recorded.get(channel)!.from}, ${from})`)
    recorded.set(channel, { kind, fn, from })
  }
  const real = {
    handle: put('invoke'), handleOnce: put('invoke'), removeHandler: () => {},
    on(c: string, f: Fn) { put('message')(c, f); return this },
    once(c: string, f: Fn) { put('message')(c, f); return this },
    removeListener() { return this }
  }
  const ipc = createGatedIpc(real as never, { mode: () => mode, log })
  for (const { file, name } of REGISTERS) {
    from = `${path.relative(ROOT, file)} ${name}`
    const mod = await import(file) as Record<string, (...a: unknown[]) => void>
    mod[name](ipc, stub(), stub(), stub())
  }
  return { recorded, log }
}

function sourceChannels(): Set<string> {
  // Any receiver, not only `ipc`: a registration through a renamed handle is
  // still read here (and the ratchet requires the GatedIpc to be named ipc).
  // Only channel-shaped literals (`area:name`), and only in src/main: the
  // preload's `ipcRenderer.on` listeners are the other end, not registrations.
  const out = new Set<string>()
  const re = /(?:\.(?:handle|handleOnce|on|once)\(|(?<![.\w])handle\(\s*[\w.]+\s*,)\s*'([A-Za-z]+:[^']+)'/g
  for (const file of walk(MAIN)) {
    for (const m of stripComments(fs.readFileSync(file, 'utf8')).matchAll(re)) out.add(m[1])
  }
  return out
}

describe('IPC_VIEW_POLICY classifies every channel (#315 gap 3)', () => {
  it('finds the register functions from source, including the two outside src/main/ipc', () => {
    const names = REGISTERS.map((r) => r.name)
    expect(names.length).toBeGreaterThanOrEqual(22)
    expect(names).toContain('registerContextMenuIpc')
    expect(names).toContain('registerCapturePrerequisitesIpc')
  })

  it('every registered channel is in the table, and every table entry is registered', async () => {
    const { recorded } = await registerAll('live')
    const registered = [...recorded.keys()].sort()
    const table = Object.keys(IPC_VIEW_POLICY).sort()
    expect(registered.filter((c) => !table.includes(c)), 'unclassified: add to view-policy.ts').toEqual([])
    expect(table.filter((c) => !registered.includes(c)), 'stale: delete from view-policy.ts').toEqual([])
    expect(registered.length).toBeGreaterThanOrEqual(200)
  })

  it('the channel literals in src/main, on any receiver, are the table, both ways', () => {
    const literals = [...sourceChannels()].sort()
    const table = Object.keys(IPC_VIEW_POLICY).sort()
    expect(literals.filter((c) => !table.includes(c)), 'unclassified literal').toEqual([])
    expect(table.filter((c) => !literals.includes(c)), 'table entry with no registration in src/').toEqual([])
  })

  it('every value is allow or deny', () => {
    for (const [c, v] of Object.entries(IPC_VIEW_POLICY)) expect(['allow', 'deny'], c).toContain(v)
  })

  it('in a view, every deny channel answers view-read-only (invoke) or is dropped (message), without its handler running', async () => {
    const { recorded, log } = await registerAll('view')
    const deny = Object.entries(IPC_VIEW_POLICY).filter(([, v]) => v === 'deny').map(([c]) => c)
    expect(deny.length).toBeGreaterThan(50)
    const spyCalls = Object.values(electronSpies).map((s) => s.mock.calls.length)
    for (const channel of deny) {
      const r = recorded.get(channel)!
      const event = stub()
      // Identity, not shape: no real handler returns this frozen object, so it
      // can only have come from the gate, before the handler.
      if (r.kind === 'invoke') expect(r.fn(event, stub(), stub()), channel).toBe(VIEW_READ_ONLY)
      else {
        expect(r.fn(event, stub(), stub()), channel).toBeUndefined()
        expect(log, channel).toHaveBeenCalledWith(`[ipc] dropped ${channel}: view-read-only`)
      }
    }
    // Nothing a deny handler would have reached for was touched.
    expect(Object.values(electronSpies).map((s) => s.mock.calls.length)).toEqual(spyCalls)
  })

  it('the deny list holds the writes #315 names', () => {
    for (const c of [
      'data:executeExportPlan', 'data:resolveExportPlan', 'data:approveRawTranscripts', 'delivery:setExcluded',
      'delivery:answer', 'scope:addTarget', 'chain:anchorNow', 'chain:upgrade', 'config:save', 'config:patch',
      'terminal:spawn', 'terminal:write', 'httpCapture:start', 'browser:launch', 'plugins:setEnabled',
      'artifacts:reveal', 'data:revealExport', 'debug:reveal', 'plugins:openFolder', 'events:setNote',
      'events:setPinned', 'marker:create', 'screenshot:capture', 'overlay:quickMark', 'recording:toggle'
    ]) expect(IPC_VIEW_POLICY[c], c).toBe('deny')
  })
})

describe('the context menu has no side door to a deny action (owner ruling (b))', () => {
  const source = stripComments(fs.readFileSync(path.join(MAIN, 'context-menu.ts'), 'utf8'))

  it('context-menu.ts imports only Electron, and from Electron only menus and windows', () => {
    const imports = [...source.matchAll(/^import\s+(type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/gm)]
    const modules = imports.map((m) => m[3]).sort()
    expect(modules).toEqual(['./ipc/gate', 'electron'])
    const electron = imports.find((m) => m[3] === 'electron')!
    const values = electron[2].split(',').map((s) => s.trim()).filter((s) => s && !s.startsWith('type '))
    expect(values.sort()).toEqual(['BrowserWindow', 'Menu'])
    expect(source).not.toMatch(/\b(shell|dialog|webContents\.send|\.send\(|ipcMain|fs\.|require\()/)
  })

  it('the Chromium menu is only standard edit roles (plus Inspect Element in dev)', async () => {
    const { buildContextMenuTemplate } = await import('../src/main/context-menu')
    const roles = new Set<string>()
    for (const isEditable of [true, false]) for (const sel of ['', 'x']) for (const flag of [true, false]) {
      const t = buildContextMenuTemplate({ isEditable, selectionText: sel, editFlags: { canCut: flag, canCopy: flag, canPaste: flag, canSelectAll: flag } })
      for (const item of t) {
        expect(item.click, JSON.stringify(item)).toBeUndefined()
        if (item.type !== 'separator') roles.add(String(item.role))
      }
    }
    expect([...roles].sort()).toEqual(['copy', 'cut', 'paste', 'selectAll'])
  })

  it('a renderer-built menu item only reports its id back; choosing it calls nothing in main', async () => {
    const { recorded } = await registerAll('view')
    const ui = recorded.get('ui:contextMenu')!
    menuTemplates.length = 0
    const before = Object.values(electronSpies).map((s) => s.mock.calls.length)
    const result = ui.fn({ sender: {} }, [
      { id: 'export', label: 'Export…' }, { type: 'separator' }, { id: 'reveal', label: 'Reveal in Finder' }
    ]) as Promise<string | null>
    const template = menuTemplates.at(-1) as Array<{ click?: () => unknown; role?: string }>
    expect(template.filter((i) => i.role)).toEqual([])
    for (const item of template) expect(item.click?.()).toBeUndefined()
    pending.splice(0).forEach((close) => close())
    // The last click wins; the renderer acts on the id through its own IPC,
    // which the gate checks like any other call.
    expect(await result).toBe('reveal')
    expect(Object.values(electronSpies).map((s) => s.mock.calls.length)).toEqual(before)
  })
})
