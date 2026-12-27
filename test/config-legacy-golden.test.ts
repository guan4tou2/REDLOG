// Spec 073 T006. Twelve project config.yaml files in the shapes projects have
// today, and what `loadConfig` returns for each, pinned as a golden; plus a
// frozen copy of today's DEFAULT_CONFIG.
//
// Why: Spec 073 moves machine-wide settings out of config.yaml and decides, per
// key, whether a project's value is its own or merely the old default. Both
// halves need to know what a given file means today. The golden is that
// meaning, written down before anything changes it; the frozen defaults are
// what the plan calls LEGACY_V1_DEFAULTS.
//
// The fixture files in test/fixtures/config-legacy/:
//   written-*  were written by today's `saveConfig` from DEFAULT_CONFIG plus a
//              patch (the test regenerates them and compares text, line
//              endings aside, so they stay "what main writes").
//   hand-*     are shapes `saveConfig` no longer produces (an old `overlay:`
//              block, sections left out); they are committed as they are.
//              `hand-pre-ruling7-screenshot` is `written-default.yaml` as
//              main wrote it before ruling 7 (git 743dbc60~1): its
//              screenshot block still has intervalSec / diffThreshold /
//              captureOnCommand, which a load must keep and a save write back.
//              `hand-packs-with-members` is what main wrote for a project with
//              the Host monitors pack on and one member switched off, before
//              the capture packs were removed (#138 S1, 2026-12-22; it was
//              `written-packs-with-members` until then). Three hand fixtures
//              carry `packs` / `packMembers`; a load reads them as
//              `optionalCapture` switches and drops the old keys.
//
// To rewrite after an intended change:
//   REDLOG_WRITE_CONFIG_LEGACY=1 npx vitest run test/config-legacy-golden.test.ts
//
// Note for readers of the Spec 073 plan: the owner's no-compatibility ruling
// (Spec 077 R8) may remove the need for LEGACY_V1_DEFAULTS and for reading old
// shapes at all. This file pins what exists; it does not argue it must stay.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_CONFIG, loadConfig, saveConfig, type RedLogConfig } from '../src/core/config'
import '../src/main/config-store'

const DIR = path.join(__dirname, 'fixtures', 'config-legacy')
const GOLDEN = path.join(DIR, 'loaded.golden.json')
const FROZEN = path.join(DIR, 'legacy-v1-defaults.json')
const WRITE = process.env.REDLOG_WRITE_CONFIG_LEGACY === '1'

type Patch = (c: RedLogConfig) => void

/** Written by saveConfig: DEFAULT_CONFIG with one change. */
const WRITTEN: Record<string, Patch> = {
  'written-default': () => {},
  'written-operator-changed': (c) => { c.operator = { id: 'alice-9', name: 'Alice Nguyen' } },
  'written-port-changed': (c) => { c.httpCapture = { ...c.httpCapture, port: 7788, listenHost: '0.0.0.0', routeTerminals: true } },
  'written-personal-domains-changed': (c) => { c.scope.personalDomains = ['127.0.0.0/8', '::1', 'localhost', '10.8.0.5', 'jump.example.test'] },
  'written-offline-and-whitelist': (c) => { c.network = { ...c.network, offline: true, whitelist: ['203.0.113.7'], ipMode: 'dns' } },
  'written-scope-and-loot': (c) => {
    c.scope = { ...c.scope, targets: ['app.example.test', '198.51.100.0/24'], excludeTargets: ['mail.example.test'], warnOnViolation: false }
    c.loot = { disabledRules: [] }
    c.redaction = { ...c.redaction, denylist: ['internal-token'] }
  },
  'written-optional-capture': (c) => {
    c.optionalCapture = { ...c.optionalCapture, fileWatcher: true, connectionMonitor: true }
  }
}

/** Shapes no current save produces. */
const HAND: Record<string, string> = {
  'hand-old-overlay-block': `engagement:
  id: old-project
  activeTarget: null
operator:
  id: operator-1
  name: Operator
overlay:
  autoShow: true
  opacity: 0.6
  clickThrough: false
  position: { x: 40, y: 60 }
network:
  whitelist: []
  checkInterval: 60
`,
  'hand-pack-members-absent': `engagement:
  id: no-members
operator:
  id: operator-1
  name: Operator
packs:
  hostMonitors: true
  windowsOutput: true
`,
  'hand-minimal': `engagement:
  id: minimal
`
}

/** Hand fixtures kept as files (too long to write out here); never rewritten. */
const HAND_FILES = ['hand-pre-ruling7-screenshot', 'hand-packs-with-members']
const RULING7_KEYS = { intervalSec: 0, diffThreshold: 5, captureOnCommand: false }

const NAMES = [...Object.keys(WRITTEN), ...Object.keys(HAND), ...HAND_FILES]
const ALL_OFF = { fileWatcher: false, connectionMonitor: false, processMonitor: false, powershellTranscript: false }

function writtenText(patch: Patch): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-legacy-'))
  try {
    const c = structuredClone(DEFAULT_CONFIG)
    patch(c)
    saveConfig(dir, c)
    return fs.readFileSync(path.join(dir, 'config.yaml'), 'utf8')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

/** Read from a project directory with a fixed name: a file whose engagement
 *  is the shared `default` reads as the project's own id, the directory's
 *  name (Spec 071 FR-007). */
const PROJECT_ID = 'legacy-project'

function load(name: string): RedLogConfig {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-legacy-'))
  const dir = path.join(root, PROJECT_ID)
  try {
    fs.mkdirSync(dir)
    fs.copyFileSync(path.join(DIR, `${name}.yaml`), path.join(dir, 'config.yaml'))
    return JSON.parse(JSON.stringify(loadConfig(dir))) as RedLogConfig
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

const lf = (s: string): string => s.replace(/\r\n/g, '\n')

// A file with a pack switched on is converted by asking this computer's plugin
// state (~/.redlog/plugins/state.json): read an empty home, not the developer's.
// main/config-store.ts is what supplies that state to `loadConfig`; it is
// imported above so the fixtures load wired as they are in the app.
const prevHome = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
let home: string
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-legacy-home-'))
  process.env.USERPROFILE = home
  process.env.HOME = home
})
afterAll(() => {
  for (const [k, v] of Object.entries(prevHome)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  fs.rmSync(home, { recursive: true, force: true })
})

describe('config.yaml shapes in the field, as loadConfig reads them today (Spec 073 T006)', () => {
  it('writes the fixtures and the golden when asked', () => {
    if (!WRITE) return
    fs.mkdirSync(DIR, { recursive: true })
    for (const [name, patch] of Object.entries(WRITTEN)) fs.writeFileSync(path.join(DIR, `${name}.yaml`), writtenText(patch))
    for (const [name, text] of Object.entries(HAND)) fs.writeFileSync(path.join(DIR, `${name}.yaml`), text)
    // The frozen v1 defaults are written once, not regenerated: see the last test.
    if (!fs.existsSync(FROZEN)) fs.writeFileSync(FROZEN, JSON.stringify(JSON.parse(JSON.stringify(DEFAULT_CONFIG)), null, 2) + '\n')
    const golden: Record<string, RedLogConfig> = {}
    for (const name of NAMES) golden[name] = load(name)
    fs.writeFileSync(GOLDEN, JSON.stringify(golden, null, 1) + '\n')
  })

  it('there are exactly twelve fixtures and each is on disk', () => {
    expect(NAMES).toHaveLength(12)
    for (const name of NAMES) expect(fs.existsSync(path.join(DIR, `${name}.yaml`)), name).toBe(true)
  })

  it('the written-* fixtures are what saveConfig writes today', () => {
    for (const [name, patch] of Object.entries(WRITTEN)) {
      expect(lf(fs.readFileSync(path.join(DIR, `${name}.yaml`), 'utf8')), name).toBe(lf(writtenText(patch)))
    }
  })

  it('loadConfig returns the recorded value for every fixture', () => {
    const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, RedLogConfig>
    expect(Object.keys(golden).sort()).toEqual([...NAMES].sort())
    for (const name of NAMES) expect(load(name), name).toEqual(golden[name])
  })

  it('what the golden shows about the old shapes', () => {
    const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, RedLogConfig & { overlay?: unknown }>
    // The legacy overlay block is carried through the load untouched (main reads it once to seed the HUD).
    expect(golden['hand-old-overlay-block'].overlay).toMatchObject({ autoShow: true, opacity: 0.6 })
    // A key a file leaves out reads as the default.
    expect(golden['hand-minimal'].operator).toEqual({ id: 'operator-1', name: 'Operator' })
    expect(golden['hand-minimal'].httpCapture).toMatchObject({ port: 6661, listenHost: '127.0.0.1' })
    expect(golden['hand-minimal'].optionalCapture).toEqual(ALL_OFF)
    // The capture packs (#138 S1): no loaded config has the old keys, and each
    // old file records what it recorded before. Both packs on with no member
    // switch: all four sources.
    for (const name of NAMES) {
      expect(golden[name], name).not.toHaveProperty('packs')
      expect(golden[name], name).not.toHaveProperty('packMembers')
    }
    expect(golden['hand-pack-members-absent'].optionalCapture)
      .toEqual({ fileWatcher: true, connectionMonitor: true, processMonitor: true, powershellTranscript: true })
    // Host monitors on, the process monitor switched off inside it, Windows output off.
    expect(golden['hand-packs-with-members'].optionalCapture)
      .toEqual({ fileWatcher: true, connectionMonitor: true, processMonitor: false, powershellTranscript: false })
    // Both packs off and no member switch, which is what every project that
    // never touched them holds: nothing starts.
    expect(golden['hand-pre-ruling7-screenshot'].optionalCapture).toEqual(ALL_OFF)
    expect(golden['written-optional-capture'].optionalCapture).toEqual({ ...ALL_OFF, fileWatcher: true, connectionMonitor: true })
    // A file that says the shared `default` is the project's own engagement.
    expect(golden['written-default'].engagement.id).toBe(PROJECT_ID)
    expect(golden['hand-minimal'].engagement.id).toBe('minimal')
    // Today the operator is whatever the project file says.
    expect(golden['written-operator-changed'].operator).toEqual({ id: 'alice-9', name: 'Alice Nguyen' })
  })

  it('a file written before ruling 7 keeps its three screenshot keys through a load and a save', () => {
    const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, RedLogConfig>
    // The new default block is added beside them, switched off: the old
    // `intervalSec` does not turn it on.
    const PERIODIC_OFF = { periodic: { enabled: false, intervalSec: 60, diffThreshold: 5 } }
    expect(golden['hand-pre-ruling7-screenshot'].screenshot).toEqual({ quality: 85, ...RULING7_KEYS, ...PERIODIC_OFF })
    const loaded = load('hand-pre-ruling7-screenshot')
    expect(loaded.screenshot).toEqual({ quality: 85, ...RULING7_KEYS, ...PERIODIC_OFF })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-legacy-'))
    try {
      saveConfig(dir, loaded)
      const back = fs.readFileSync(path.join(dir, 'config.yaml'), 'utf8')
      expect(back).toMatch(/\n  intervalSec: 0\n  diffThreshold: 5\n  captureOnCommand: false\n/)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('legacy-v1-defaults.json is v1\'s DEFAULT_CONFIG; today\'s differs only by the keys ruling 7 removed and the capture packs, and any other change is the cue to keep the old copy alive in code', () => {
    const frozen = JSON.parse(fs.readFileSync(FROZEN, 'utf8'))
    // Ruling 7 (2026-11-12, carried out 2026-11-18) removed timed and
    // on-command screenshots. Their three defaults left DEFAULT_CONFIG after
    // the freeze; the frozen copy keeps them as v1 had them, and nothing reads
    // them any more (test/timed-capture-removed-main.test.ts). Any other
    // difference is still the cue above.
    const REMOVED_SINCE_FREEZE = ['intervalSec', 'diffThreshold', 'captureOnCommand']
    expect(Object.keys(frozen.screenshot).filter((k) => REMOVED_SINCE_FREEZE.includes(k)).sort()).toEqual([...REMOVED_SINCE_FREEZE].sort())
    for (const k of REMOVED_SINCE_FREEZE) delete frozen.screenshot[k]
    // D11 ruling 41 (2026-12-06) removed `retention.bookmarks` with the
    // Bookmarks page; the frozen copy keeps its default, and a config.yaml that
    // still has the key loads (test/one-retention-model.test.ts).
    expect(frozen.retention.bookmarks).toEqual({ keepDays: 0 })
    delete frozen.retention.bookmarks
    // #138 S1 (2026-12-22) removed the capture packs: v1's two pack switches
    // (both off) became one switch per source (all off). The frozen copy keeps
    // `packs` as v1 had it; a config.yaml that still has it is converted when
    // read (test/optional-capture.test.ts).
    expect(frozen.packs).toEqual({ hostMonitors: false, windowsOutput: false })
    delete frozen.packs
    const today = JSON.parse(JSON.stringify(DEFAULT_CONFIG))
    // The owner's ruling of 2026-12-25 (§3) brought periodic capture back in a
    // block of its own, off by default; v1 had none. A v1 file's top-level
    // keys above are still not read (test/periodic-screenshot-agent.test.ts).
    expect(today.screenshot.periodic).toEqual({ enabled: false, intervalSec: 60, diffThreshold: 5 })
    delete today.screenshot.periodic
    expect(today.optionalCapture).toEqual(ALL_OFF)
    delete today.optionalCapture
    expect(today).toEqual(frozen)
  })
})
