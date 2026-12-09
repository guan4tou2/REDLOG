import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { loadConfig, saveConfig, readScopeFile, snapshotScope, type RedLogConfig } from '../src/core/config'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-test-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('loadConfig', () => {
  it('returns defaults when no config file exists, with the project directory\'s name as engagement (Spec 071 FR-007)', () => {
    const config = loadConfig(tmpDir)
    expect(config.engagement.id).toBe(path.basename(tmpDir))
    expect(config.network.whitelist).toEqual([])
    expect(config.network.blacklist).toEqual([])
    expect(config.network.checkInterval).toBe(60)
    expect(config.scope.warnOnViolation).toBe(true)
    expect(config.agentTailer?.sources ?? {}).toEqual({})
  })

  it('reads hand-written YAML 1.2 core scalars as values, not strings', () => {
    fs.writeFileSync(path.join(tmpDir, 'config.yaml'),
      'scope:\n  scopeFile: ~\n  warnOnViolation: False\nscreenshot:\n  quality:\n  captureOnCommand: TRUE\nhttpCapture:\n  port: 0x1A05\n')
    const config = loadConfig(tmpDir)
    expect(config.scope.scopeFile).toBeNull()
    expect(config.scope.warnOnViolation).toBe(false)
    expect(config.screenshot.quality).toBeNull()
    // A key nothing reads any more (ruling 7) is still read as a value.
    expect((config.screenshot as Record<string, unknown>).captureOnCommand).toBe(true)
    expect(config.httpCapture.port).toBe(6661)
  })

  it('merges partial config with defaults', () => {
    fs.writeFileSync(path.join(tmpDir, 'config.yaml'), 'engagement:\n  id: test-123\n')
    const config = loadConfig(tmpDir)
    expect(config.engagement.id).toBe('test-123')
    expect(config.network.checkInterval).toBe(60)
    expect(config.agentTailer?.sources ?? {}).toEqual({})
  })

})

describe('saveConfig', () => {
  it('writes yaml that loadConfig can read back', () => {
    const config = loadConfig(tmpDir)
    config.engagement.id = 'roundtrip-test'
    config.network.whitelist = ['10.8.0.1']
    saveConfig(tmpDir, config)
    const reloaded = loadConfig(tmpDir)
    expect(reloaded.engagement.id).toBe('roundtrip-test')
    expect(reloaded.network.whitelist).toEqual(['10.8.0.1'])
  })
})

// A loaded config is the caller's to change, and callers do: targetContext:set
// assigns `engagement.activeTarget` and saves. loadConfig handed out the
// defaults' own objects, all of them when there was no config.yaml (a shallow
// `{ ...DEFAULT_CONFIG }`) and any section or array a file left unset, so one
// such write changed the defaults for every later load in the process: a new
// project inherited the last one's current target, and a whitelist entry
// crossed projects.
describe('loadConfig hands each caller its own defaults', () => {
  // A fresh module per case, so what fails is the case's own change, not one
  // an earlier test in this file made to the shared defaults.
  const freshLoad = async (): Promise<typeof loadConfig> => {
    vi.resetModules()
    return (await import('../src/core/config')).loadConfig
  }
  const dirs: string[] = []
  const newDir = (yaml?: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-defaults-'))
    dirs.push(dir)
    if (yaml) fs.writeFileSync(path.join(dir, 'config.yaml'), yaml)
    return dir
  }
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

  // The documented defaults (docs/TESTING.md Part 2) for what the cases touch.
  const expectDefaults = (config: RedLogConfig, dir: string): void => {
    expect(config.engagement.id).toBe(path.basename(dir))
    expect(config.engagement.activeTarget).toBeNull()
    expect(config.network.whitelist).toEqual([])
    expect(config.scope.targets).toEqual([])
  }

  it('a change to a config loaded with no file reaches no later load', async () => {
    const load = await freshLoad()
    const first = load(newDir())
    first.network.whitelist.push('198.51.100.7')
    first.scope.targets.push('10.10.11.0/24')
    first.engagement.activeTarget = '10.10.11.24'
    first.engagement.id = 'project-a'
    const fresh = newDir()
    expectDefaults(load(fresh), fresh)
    const partialDir = newDir('operator:\n  id: op-b\n')
    const partial = load(partialDir)
    expect(partial.operator.id).toBe('op-b')
    expectDefaults(partial, partialDir)
  })

  it('a change to a section the file left unset reaches no later load', async () => {
    const load = await freshLoad()
    const first = load(newDir('operator:\n  id: op-a\n'))
    first.network.whitelist.push('198.51.100.7')
    first.engagement.activeTarget = '10.10.11.24'
    const fresh = newDir()
    expectDefaults(load(fresh), fresh)
    const partialDir = newDir('operator:\n  id: op-b\n')
    expectDefaults(load(partialDir), partialDir)
  })
})

describe('agent capture project configuration', () => {
  it('has no permitted sources by default and roundtrips explicit per-tool authorization', () => {
    const config = loadConfig(tmpDir)
    expect(config.agentTailer?.sources ?? {}).toEqual({})
    config.agentTailer = { sources: { codex: { enabled: true, installationId: 'local-receipt', workPaths: [tmpDir], startedAt: 1000 } } }
    saveConfig(tmpDir, config)
    expect(loadConfig(tmpDir).agentTailer?.sources).toEqual(config.agentTailer.sources)
  })
})

describe('readScopeFile', () => {
  it('loads plain text file with one target per line', () => {
    const scopePath = path.join(tmpDir, 'scope.txt')
    fs.writeFileSync(scopePath, '# comment\n192.168.1.0/24\n*.example.com\n\n')
    expect(readScopeFile(scopePath)).toEqual({ ok: true, entries: ['192.168.1.0/24', '*.example.com'] })
  })

  it('loads JSON array', () => {
    const scopePath = path.join(tmpDir, 'scope.json')
    fs.writeFileSync(scopePath, JSON.stringify(['10.0.0.1', 'target.com']))
    expect(readScopeFile(scopePath)).toEqual({ ok: true, entries: ['10.0.0.1', 'target.com'] })
  })
})

describe('snapshotScope — the scope actually in force', () => {
  // `config.scope.targets` is not the boundary the policy sees: a project can
  // point at a Burp or ZAP scope file, and what is enforced is the
  // concatenation. That merge used to be written out by hand at three call
  // sites, which is three chances for "the scope" to mean three things.
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-scope-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const cfg = (scope: Record<string, unknown>): RedLogConfig =>
    ({ scope } as unknown as RedLogConfig)

  it('merges the scope file into the targets, deduped and in order', () => {
    const file = path.join(dir, 'scope.txt')
    fs.writeFileSync(file, 'b.example\n# a comment\na.example\nb.example\n')
    const s = snapshotScope(cfg({ targets: ['a.example'], excludeTargets: ['x.example'], scopeFile: file }))
    expect(s.scopeFileState).toBe('ok')
    expect(s.targets).toEqual(['a.example', 'b.example'])
    expect(s.excludeTargets).toEqual(['x.example'])
    // The count is what the FILE listed, before deduping against the config
    // list — it describes the file, not the merge.
    expect(s.scopeFileEntries).toBe(3)
  })

  it('hashes the file contents, so editing it on disk moves the boundary', () => {
    // The path alone cannot say the scope changed — an operator editing the
    // file changes what is enforced without touching config.yaml.
    const file = path.join(dir, 'scope.txt')
    fs.writeFileSync(file, 'a.example\n')
    const before = snapshotScope(cfg({ targets: [], scopeFile: file })).scopeFileSha256
    fs.writeFileSync(file, 'a.example\nb.example\n')
    const after = snapshotScope(cfg({ targets: [], scopeFile: file })).scopeFileSha256
    expect(before).toBeTruthy()
    expect(after).not.toBe(before)
  })

  it('reports a missing file as unreadable and keeps the config targets', () => {
    const s = snapshotScope(cfg({ targets: ['a.example'], scopeFile: path.join(dir, 'nope.txt') }))
    expect(s).toMatchObject({
      scopeFileState: 'unreadable', targets: ['a.example'], scopeFileSha256: null, scopeFileEntries: 0
    })
  })

  it.each([['{bad JSON', 'invalid'], ['[]', 'ok']])('reports the state of a scope file containing %s', (body, state) => {
    const file = path.join(dir, 'scope.json')
    fs.writeFileSync(file, body)
    expect(snapshotScope(cfg({ targets: ['a.example'], scopeFile: file }))).toMatchObject({
      scopeFileState: state, targets: ['a.example'], scopeFileSha256: null, scopeFileEntries: 0
    })
  })

  it('handles a project with no scope block at all', () => {
    expect(snapshotScope({} as RedLogConfig)).toMatchObject({
      targets: [], excludeTargets: [], scopeFile: null, scopeFileState: 'none', scopeFileSha256: null
    })
  })
})
