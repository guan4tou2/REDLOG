import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as yaml from 'js-yaml'
import { readFuseWires, fuseMismatches, configuredFuses, expectedFuses, FUSE_INDEX } from '../scripts/verify-fuses.mjs'

const root = path.resolve(__dirname, '..')
const builderConfig = path.join(root, 'electron-builder.yml')

describe('electronFuses in electron-builder.yml', () => {
  const fuses = configuredFuses(builderConfig) as Record<string, boolean>

  it('turns off ELECTRON_RUN_AS_NODE and NODE_OPTIONS in the packaged binary', () => {
    expect(fuses.runAsNode).toBe(false)
    expect(fuses.enableNodeOptionsEnvironmentVariable).toBe(false)
  })

  it('turns off the Node inspector switches by default (the release variant)', () => {
    expect(fuses.enableNodeCliInspectArguments).toBe(false)
    expect(expectedFuses(builderConfig)).toEqual(fuses)
    expect(expectedFuses(builderConfig, 'release')).toEqual(fuses)
  })

  it('the smoke variant turns that one fuse back on and leaves the rest', () => {
    const smoke = expectedFuses(builderConfig, 'smoke') as Record<string, boolean>
    expect(smoke).toEqual({ ...fuses, enableNodeCliInspectArguments: true })
    expect(() => expectedFuses(builderConfig, 'debug')).toThrow(/Unknown build variant/)
  })

  it('verify-fuses.mjs has no #! line (it is imported here; one broke the import on CRLF checkouts)', () => {
    expect(fs.readFileSync(path.join(root, 'scripts/verify-fuses.mjs'), 'utf8').startsWith('#!')).toBe(false)
  })

  it('names only options the installed electron-builder accepts', () => {
    const scheme = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/app-builder-lib/scheme.json'), 'utf8'))
    const known = Object.keys(scheme.definitions.FuseOptionsV1.properties)
    const raw = (yaml.load(fs.readFileSync(builderConfig, 'utf8')) as { electronFuses: Record<string, unknown> }).electronFuses
    for (const key of Object.keys(raw)) expect(known, key).toContain(key)
    for (const key of Object.keys(FUSE_INDEX)) expect(known, key).toContain(key)
  })
})

// RunAsNode off breaks anything that runs the RedLog binary as plain Node. None
// does today; this is where a new one would be caught before it ships broken.
describe('nothing in production runs the app binary as Node', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|tsx|js|cjs|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : [])
  const sources = [...files(path.join(root, 'src')), ...files(path.join(root, 'cli'))]

  // C3.2(a): the bundle import is an Electron utilityProcess, started by
  // Electron as its own service rather than as the app binary run as Node, so
  // RunAsNode off does not stop it (the install smoke imports a bundle on the
  // installed build). It is allowed in that one file only.
  it.each([
    ['ELECTRON_RUN_AS_NODE', /ELECTRON_RUN_AS_NODE/, []],
    ['child_process.fork', /(?<!utilityProcess\.)\bfork\s*\(/, []],
    ['utilityProcess', /\butilityProcess\b/, ['src/main/index.ts']],
    ['spawning process.execPath', /(spawn|execFile|spawnSync|execFileSync)\s*\(\s*process\.execPath/, []]
  ] as Array<[string, RegExp, string[]]>)('%s', (_name, pattern, allowed) => {
    const hits = sources.filter((f) => pattern.test(fs.readFileSync(f, 'utf8')))
      // A comment naming the API is not a call.
      .filter((f) => fs.readFileSync(f, 'utf8').split('\n').some((l) => pattern.test(l) && !/^\s*(\/\/|\*)/.test(l)))
    expect(hits.map((f) => path.relative(root, f).split(path.sep).join('/'))).toEqual(allowed)
  })
})

describe('reading a fuse wire', () => {
  const sentinel = 'TEST-FUSE-SENTINEL'
  const binary = (states: string) => Buffer.concat([Buffer.from('xx'), Buffer.from(sentinel), Buffer.from([1, states.length]), Buffer.from(states), Buffer.from('yy')])

  it('reads each fuse state in wire order', () => {
    expect(readFuseWires(binary('01r1'), sentinel)).toEqual([{ version: 1, states: ['off', 'on', 'removed', 'on'] }])
  })

  it('reads both wires of a universal binary', () => {
    expect(readFuseWires(Buffer.concat([binary('0'), binary('1')]), sentinel)).toHaveLength(2)
  })

  it('names a configured fuse the binary disagrees with', () => {
    const [wire] = readFuseWires(binary('10100000'), sentinel)
    expect(fuseMismatches(wire, { runAsNode: false, enableNodeOptionsEnvironmentVariable: false })).toEqual([
      'runAsNode: expected off, binary has on',
      'enableNodeOptionsEnvironmentVariable: expected off, binary has on'
    ])
    const [flipped] = readFuseWires(binary('00000000'), sentinel)
    expect(fuseMismatches(flipped, { runAsNode: false, enableNodeOptionsEnvironmentVariable: false })).toEqual([])
  })

  it('reports a fuse the Electron build does not have', () => {
    const [short] = readFuseWires(binary('0'), sentinel)
    expect(fuseMismatches(short, { onlyLoadAppFromAsar: true })).toEqual(["onlyLoadAppFromAsar: not in this Electron's fuse wire"])
  })
})
