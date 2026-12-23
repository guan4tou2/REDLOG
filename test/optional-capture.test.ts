import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { loadConfig, prepareOpenConfig } from '../src/core/config'
import { isOptionalCaptureOn, readLegacyCapturePacks, OPTIONAL_CAPTURE_SOURCES } from '../src/core/optional-capture'
import { loadPlugins } from '../src/core/plugins/loader'
// The main process's config writer is what hands `loadConfig` this computer's
// plugin state (core/config.ts does not read it: the renderer imports that
// file). Loaded here as the app loads it, so the conversion below runs wired
// the way it runs in production.
import '../src/main/config-store'

// One switch per optional capture source (#138 S1, 2026-12-22). The capture
// packs of Spec 035 — a bundled plugin, a pack switch and a member switch in
// front of each source — are gone; a project file that still has their keys
// is read as the switches that record exactly what it recorded.

const ROOT = path.join(__dirname, '..')
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const SECTIONS = ['fileWatcher', 'processMonitor', 'connectionMonitor', 'powershellTranscript', 'agentTailer']
const ALL_OFF = { fileWatcher: false, connectionMonitor: false, processMonitor: false, powershellTranscript: false }

/** Every test reads an empty home: the conversion asks this computer's plugin
 *  state (~/.redlog/plugins/state.json), and the developer's own must not
 *  decide a result. */
let home: string
const prevHome = { u: process.env.USERPROFILE, h: process.env.HOME }
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-optional-home-'))
  process.env.USERPROFILE = home
  process.env.HOME = home
})
afterEach(() => {
  for (const [k, v] of [['USERPROFILE', prevHome.u], ['HOME', prevHome.h]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
  fs.rmSync(home, { recursive: true, force: true })
})

const disablePlugins = (...ids: string[]): void => {
  const dir = path.join(home, '.redlog', 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ disabled: ids }))
}

function withProject<T>(yamlText: string | null, run: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-optional-'))
  try {
    if (yamlText !== null) fs.writeFileSync(path.join(dir, 'config.yaml'), yamlText)
    return run(dir)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

describe('optional capture: config', () => {
  it('ships every source off, with no pack keys and no per-section enabled switch', () => {
    withProject(null, (dir) => {
      const c = loadConfig(dir) as unknown as Record<string, Record<string, unknown>>
      expect(c.optionalCapture).toEqual(ALL_OFF)
      expect(c).not.toHaveProperty('packs')
      expect(c).not.toHaveProperty('packMembers')
      for (const k of SECTIONS) expect({ k, enabled: c[k]?.enabled }).toEqual({ k, enabled: undefined })
    })
  })

  it('names the four sources, in the order the runtime applies them', () => {
    expect([...OPTIONAL_CAPTURE_SOURCES]).toEqual(['fileWatcher', 'connectionMonitor', 'processMonitor', 'powershellTranscript'])
  })

  it('opens a config that still holds keys of a removed source', () => {
    // The clipboard monitor was removed. A key RedLog no longer reads is
    // unknown, not invalid — and it does not become a switch.
    withProject('clipboard:\n  pollMs: 1500\n  storePreview: true\npackMembers:\n  clipboard: true\n', (dir) => {
      const c = loadConfig(dir)
      expect(c.optionalCapture).toEqual(ALL_OFF)
    })
  })

  it('never reads a per-section enabled key back in', () => {
    // These were removed in Spec 035 and stale values still sit in old project
    // files: reading one again would start capture nobody asked for.
    const text = SECTIONS.slice(0, 4).map((k) => `${k}:\n  enabled: true\n`).join('')
    withProject(text, (dir) => expect(loadConfig(dir).optionalCapture).toEqual(ALL_OFF))
    for (const file of ['src/main/index.ts', 'src/main/config-apply.ts', 'src/core/capture-health.ts', 'src/main/config-audit.ts',
      'src/core/optional-capture.ts', 'src/renderer/src/components/settings/CaptureControlPage.tsx',
      'src/renderer/src/components/settings/OptionalSourceRow.tsx', 'src/renderer/src/components/settings/AgentsPanel.tsx']) {
      const src = read(file)
      for (const k of SECTIONS) {
        expect({ file, k, reads: new RegExp(`\\b${k}\\??\\.enabled\\b`).test(src) }).toEqual({ file, k, reads: false })
      }
    }
  })

  it('leaves the pack keys to the one function that converts them', () => {
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(e.name)) files.push(p)
      }
    }
    walk(path.join(ROOT, 'src'))
    const naming = files
      .filter((f) => /\bpackMembers\b|\bpacks\??[.:[]|pack-host-monitors|pack-windows-output/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
    // config.ts says in a comment that the keys are converted, and calls it.
    expect(naming.sort()).toEqual(['src/core/config.ts', 'src/core/optional-capture.ts'])
    expect(read('src/core/config.ts')).not.toMatch(/\.packs\b|\.packMembers\b/)
  })

  it('ships no pack manifest', () => {
    for (const id of ['pack-host-monitors', 'pack-windows-output']) {
      expect({ id, shipped: fs.existsSync(path.join(ROOT, 'plugins', id)) }).toEqual({ id, shipped: false })
    }
  })
})

describe('optional capture: isOptionalCaptureOn', () => {
  it('is on only for an explicit true', () => {
    expect(isOptionalCaptureOn({}, 'fileWatcher')).toBe(false)
    expect(isOptionalCaptureOn({ optionalCapture: {} }, 'fileWatcher')).toBe(false)
    expect(isOptionalCaptureOn({ optionalCapture: { fileWatcher: false } }, 'fileWatcher')).toBe(false)
    expect(isOptionalCaptureOn({ optionalCapture: { fileWatcher: 'yes' as never } }, 'fileWatcher')).toBe(false)
    expect(isOptionalCaptureOn({ optionalCapture: { fileWatcher: true } }, 'fileWatcher')).toBe(true)
  })

  it('reads one source from one switch', () => {
    for (const on of OPTIONAL_CAPTURE_SOURCES) {
      const cfg = { optionalCapture: { [on]: true } }
      expect(OPTIONAL_CAPTURE_SOURCES.filter((s) => isOptionalCaptureOn(cfg, s)), on).toEqual([on])
    }
  })
})

describe('optional capture: a project file from before the packs were removed', () => {
  const none = (): boolean => false
  const convert = (raw: Record<string, unknown>, disabled: string[] = []) =>
    readLegacyCapturePacks(raw, (id) => disabled.includes(id)).optionalCapture

  it('turns every member on with its pack when no member switch was set', () => {
    expect(convert({ packs: { hostMonitors: true, windowsOutput: false } }))
      .toEqual({ fileWatcher: true, connectionMonitor: true, processMonitor: true, powershellTranscript: false })
    expect(convert({ packs: { hostMonitors: true }, packMembers: {} }))
      .toEqual({ fileWatcher: true, connectionMonitor: true, processMonitor: true, powershellTranscript: false })
    expect(convert({ packs: { windowsOutput: true } }))
      .toEqual({ ...ALL_OFF, powershellTranscript: true })
  })

  it('keeps a member switch that was off inside a pack that was on', () => {
    expect(convert({ packs: { hostMonitors: true }, packMembers: { fileWatcher: false } }))
      .toEqual({ fileWatcher: false, connectionMonitor: true, processMonitor: true, powershellTranscript: false })
    expect(convert({ packs: { hostMonitors: true, windowsOutput: true }, packMembers: { processMonitor: false, connectionMonitor: false, powershellTranscript: false } }))
      .toEqual({ ...ALL_OFF, fileWatcher: true })
  })

  it('starts nothing from a pack that was off, whatever its member switches say', () => {
    // Pack off, member switch absent: the absent switch meant "on with the
    // pack", and the pack was not on.
    expect(convert({ packs: { hostMonitors: false, windowsOutput: false } })).toEqual(ALL_OFF)
    expect(convert({ packs: { hostMonitors: false }, packMembers: { fileWatcher: true, processMonitor: true } })).toEqual(ALL_OFF)
    // No pack switch at all.
    expect(convert({ packMembers: { fileWatcher: true, powershellTranscript: true } })).toEqual(ALL_OFF)
    expect(convert({ packs: {} })).toEqual(ALL_OFF)
  })

  it('reads a pack switch that is not exactly true as off, as the runtime did', () => {
    for (const value of ['true', 1, 'yes', null, { on: true }]) {
      expect(convert({ packs: { hostMonitors: value, windowsOutput: value } }), String(value)).toEqual(ALL_OFF)
    }
    expect(convert({ packs: 'on', packMembers: ['fileWatcher'] })).toEqual(ALL_OFF)
  })

  it('starts nothing from a pack whose bundled plugin was disabled on this computer', () => {
    const on = { packs: { hostMonitors: true, windowsOutput: true } }
    expect(convert(on, ['pack-host-monitors'])).toEqual({ ...ALL_OFF, powershellTranscript: true })
    expect(convert(on, ['pack-windows-output']))
      .toEqual({ fileWatcher: true, connectionMonitor: true, processMonitor: true, powershellTranscript: false })
    expect(convert(on, ['pack-host-monitors', 'pack-windows-output'])).toEqual(ALL_OFF)
  })

  it('asks for the plugin state only of a pack that was switched on', () => {
    const asked: string[] = []
    const ask = (id: string): boolean => { asked.push(id); return false }
    readLegacyCapturePacks({ packs: { hostMonitors: false, windowsOutput: false } }, ask)
    readLegacyCapturePacks({ engagement: { id: 'x' } }, ask)
    expect(asked).toEqual([])
    readLegacyCapturePacks({ packs: { hostMonitors: true } }, ask)
    expect(asked).toEqual(['pack-host-monitors'])
  })

  it('lets the old keys decide when a file has both, and drops them', () => {
    // Only a build that read the old keys writes them, so a file that has
    // them was last written by one: an `optionalCapture` beside them is what a
    // newer build left before the older one took over.
    const out = readLegacyCapturePacks({
      engagement: { id: 'x' },
      packs: { hostMonitors: false, windowsOutput: false },
      optionalCapture: { fileWatcher: true, processMonitor: true },
      fileWatcher: { watchPaths: ['/srv'] }
    }, none)
    expect(out).toEqual({ engagement: { id: 'x' }, fileWatcher: { watchPaths: ['/srv'] }, optionalCapture: ALL_OFF })
    expect(out).not.toHaveProperty('packs')
    expect(out).not.toHaveProperty('packMembers')
  })

  it('returns a file with neither old key as it is', () => {
    const current = { engagement: { id: 'x' }, optionalCapture: { fileWatcher: true } }
    expect(readLegacyCapturePacks(current, () => true)).toBe(current)
  })
})

describe('optional capture: the conversion through loadConfig', () => {
  const OLD = 'engagement:\n  id: old\npacks:\n  hostMonitors: true\n  windowsOutput: true\npackMembers:\n  processMonitor: false\n'

  it('loads the switches, without the old keys', () => {
    withProject(OLD, (dir) => {
      const c = loadConfig(dir)
      expect(c.optionalCapture).toEqual({ fileWatcher: true, connectionMonitor: true, processMonitor: false, powershellTranscript: true })
      expect(c).not.toHaveProperty('packs')
      expect(c).not.toHaveProperty('packMembers')
    })
  })

  it('honours a pack plugin disabled in ~/.redlog/plugins/state.json', () => {
    disablePlugins('pack-host-monitors')
    withProject(OLD, (dir) => {
      expect(loadConfig(dir).optionalCapture).toEqual({ ...ALL_OFF, powershellTranscript: true })
    })
  })

  it('writes only the new key at the next save, and the answer no longer depends on the plugin state', () => {
    disablePlugins('pack-host-monitors')
    withProject(OLD, (dir) => {
      const opened = prepareOpenConfig(dir)
      const text = fs.readFileSync(path.join(dir, 'config.yaml'), 'utf8')
      expect(text).not.toMatch(/^packs:|^packMembers:/m)
      expect(text).toMatch(/^optionalCapture:\n  fileWatcher: false\n  connectionMonitor: false\n  processMonitor: false\n  powershellTranscript: true\n/m)
      // The record that the pack was disabled goes away; what was converted stays off.
      fs.rmSync(path.join(home, '.redlog'), { recursive: true, force: true })
      expect(loadConfig(dir).optionalCapture).toEqual(opened.optionalCapture)
    })
  })

  it('reads a current file by its own switches, whatever the plugin state says', () => {
    disablePlugins('pack-host-monitors', 'pack-windows-output')
    withProject('optionalCapture:\n  fileWatcher: true\n', (dir) => {
      expect(loadConfig(dir).optionalCapture).toEqual({ ...ALL_OFF, fileWatcher: true })
    })
  })
})

describe('optional capture: a legacy file read before the plugin state is supplied', () => {
  // core/config.ts starts with no reader for ~/.redlog/plugins/state.json and
  // takes every pack as disabled until main/config-store.ts supplies one. A
  // path that forgets the wiring records less than before, never more.
  it('starts nothing', async () => {
    vi.resetModules()
    const fresh = await import('../src/core/config')
    withProject('packs:\n  hostMonitors: true\n  windowsOutput: true\n', (dir) => {
      expect(fresh.loadConfig(dir).optionalCapture).toEqual(ALL_OFF)
    })
  })

  it('and reads this computer\'s state once the main process has loaded', async () => {
    vi.resetModules()
    const fresh = await import('../src/core/config')
    await import('../src/main/config-store')
    disablePlugins('pack-windows-output')
    withProject('packs:\n  hostMonitors: true\n  windowsOutput: true\n', (dir) => {
      expect(fresh.loadConfig(dir).optionalCapture).toEqual({ fileWatcher: true, connectionMonitor: true, processMonitor: true, powershellTranscript: false })
    })
  })
})

describe('optional capture: plugin state left behind by the packs', () => {
  it('lists no plugin for a disabled pack id, and loads the rest', () => {
    disablePlugins('pack-host-monitors', 'pack-windows-output')
    const ids = loadPlugins().map((p) => p.manifest.id)
    expect(ids).not.toContain('pack-host-monitors')
    expect(ids).not.toContain('pack-windows-output')
    expect(ids).toContain('starter-pack')
  })
})

let db: typeof import('../src/core/db/index')
let ch: typeof import('../src/core/capture-health')
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  db = await import('../src/core/db/index')
  ch = await import('../src/core/capture-health')
  dbAvailable = true
}
const describeDB = dbAvailable ? describe : describe.skip

describeDB('optional capture: health', () => {
  let dir: string
  // The rows below say a source is not installed. That is only true on a machine
  // with nothing enrolled, which the empty home above is.
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-optional-db-'))
    db.initDB(dir)
  })
  afterEach(() => {
    db.closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const rowsFor = (config: Record<string, unknown>) => {
    ch.configureCaptureHealth(config)
    ch.invalidateHooksCache()
    return ch.getCaptureHealth().sources
  }

  it('points each row at its own switch, with no pack beside it', () => {
    const rows = rowsFor({ optionalCapture: { processMonitor: true } })
    expect(rows.find((s) => s.id === 'process-monitor')).toMatchObject({ configPath: 'optionalCapture.processMonitor', enabled: true })
    expect(rows.find((s) => s.id === 'file-watcher')).toMatchObject({ configPath: 'optionalCapture.fileWatcher', enabled: false, state: 'off' })
    expect(rows.find((s) => s.id === 'connection-monitor')).toMatchObject({ configPath: 'optionalCapture.connectionMonitor', enabled: false, state: 'off' })
    for (const row of rows) expect(row).not.toHaveProperty('packPath')
    for (const id of ['agent-claude-code', 'agent-codex']) {
      expect(rows.find((s) => s.id === id)).toMatchObject({ installed: false, enabled: false, state: 'off' })
    }
  })

  it('reports a source with no switch set as off, not as unknown', () => {
    for (const config of [{}, { optionalCapture: {} }]) {
      for (const id of ['process-monitor', 'connection-monitor', 'file-watcher']) {
        expect(rowsFor(config).find((s) => s.id === id), id).toMatchObject({ enabled: false, state: 'off' })
      }
    }
  })

  it('does not read the old keys: a pack switch left in the snapshot turns nothing on', () => {
    const rows = rowsFor({ packs: { hostMonitors: true }, packMembers: { fileWatcher: true } })
    for (const id of ['process-monitor', 'connection-monitor', 'file-watcher']) {
      expect(rows.find((s) => s.id === id), id).toMatchObject({ enabled: false, state: 'off' })
    }
  })

  it('lists the three rows with no plugin loaded at all', () => {
    // They used to disappear with their pack's plugin; nothing gates them now.
    const ids = rowsFor({ optionalCapture: { fileWatcher: true } }).map((s) => s.id)
    for (const id of ['process-monitor', 'connection-monitor', 'file-watcher', 'terminal']) expect(ids).toContain(id)
    expect(ids).not.toContain('clipboard')
  })
})
