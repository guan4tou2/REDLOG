// The command-line client ships in an installed RedLog (D38). It cannot be run
// by the packaged binary (RunAsNode is off), so Settings shows a `node` line
// and the client has to work from where it is installed.
//
// Layouts (electron-builder.yml): a packaged build runs from
// <resources>/app.asar/out/main and `extraResources` puts the client at
// <resources>/cli/redlog-cli.js; a checkout has it two levels above src/core
// and out/main.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findCli } from '../src/core/shipped-file'

const repo = path.resolve(__dirname, '..')
let root = ''
const put = (rel: string, text: string): string => {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-shipped-cli-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('findCli', () => {
  it('a packaged build finds <resources>/cli', () => {
    const cli = put('resources/cli/redlog-cli.js', '// client\n')
    expect(findCli(path.join(root, 'resources', 'app.asar', 'out', 'main'))).toBe(cli)
  })

  for (const codeDir of ['src/core', 'out/main']) {
    it(`a checkout (code in ${codeDir}) uses <checkout>/cli, not a decoy above it`, () => {
      put('cli/redlog-cli.js', '// decoy above the checkout\n')
      const own = put('checkout/cli/redlog-cli.js', '// the repository\'s\n')
      expect(findCli(path.join(root, 'checkout', codeDir))).toBe(own)
    })
  }

  it('a build without the client returns null and does not take a copy above resources', () => {
    put('cli/redlog-cli.js', '// decoy above resources\n')
    fs.mkdirSync(path.join(root, 'resources'), { recursive: true })
    expect(findCli(path.join(root, 'resources', 'app.asar', 'out', 'main'))).toBeNull()
  })
})

describe('the client names its version', () => {
  // An installed RedLog has no package.json one level above the script, so
  // before this the installed client called itself `vdev`.
  it('an installed copy reads the package.json beside it', () => {
    const copy = path.join(root, 'resources', 'cli', 'redlog-cli.js')
    fs.mkdirSync(path.dirname(copy), { recursive: true })
    fs.copyFileSync(path.join(repo, 'cli', 'redlog-cli.js'), copy)
    put('resources/cli/package.json', '{"version":"9.8.7"}')
    const out = execFileSync(process.execPath, [copy, 'help'], { encoding: 'utf8' })
    expect(out).toContain('RedLog CLI v9.8.7')
  })

  // The file the build puts there, made by the build's own script.
  it('the build writes that package.json with this build\'s version, and the installed copy reads it', () => {
    const dir = path.join(root, 'resources', 'cli')
    execFileSync(process.execPath, [path.join(repo, 'scripts', 'build-cli-manifest.mjs'), dir])
    fs.copyFileSync(path.join(repo, 'cli', 'redlog-cli.js'), path.join(dir, 'redlog-cli.js'))
    const { version } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { version: string }
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))).toEqual({ name: 'redlog-cli', version, private: true })
    expect(execFileSync(process.execPath, [path.join(dir, 'redlog-cli.js'), 'help'], { encoding: 'utf8' })).toContain(`RedLog CLI v${version}`)
  })

  it('the checkout copy still names the repository version', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { version: string }
    const out = execFileSync(process.execPath, [path.join(repo, 'cli', 'redlog-cli.js'), 'help'], { encoding: 'utf8' })
    expect(out).toContain(`RedLog CLI v${version}`)
  })
})

describe('packaging is declared', () => {
  // The Windows CI leg checks non-source files out with CRLF.
  const read = (rel: string): string => fs.readFileSync(path.join(repo, rel), 'utf8').replace(/\r\n/g, '\n')

  it('electron-builder.yml copies cli and the generated package.json', () => {
    const yml = read('electron-builder.yml')
    expect(yml).toContain('- from: cli\n    to: cli')
    expect(yml).toContain('- from: out/cli/package.json\n    to: cli/package.json')
    expect(yml).toContain('- "!out/cli/**/*"')
  })

  // electron-builder takes a file named in extraResources out of app.asar. The
  // first version of this change named the repository's package.json, and both
  // install-smoke builds stopped at "package.json was not found in this archive".
  it('no extraResources entry names the repository\'s own package.json', () => {
    expect(read('electron-builder.yml')).not.toMatch(/^\s*- from: package\.json$/m)
  })

  it('npm run build writes the generated package.json', () => {
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> }
    expect(scripts['build:cli-manifest']).toBe('node scripts/build-cli-manifest.mjs')
    expect(scripts.build).toContain('npm run build:cli-manifest')
  })

  it('verify-packaged-resources requires both files', () => {
    const script = read('scripts/verify-packaged-resources.mjs')
    expect(script).toContain("'cli/redlog-cli.js'")
    expect(script).toContain("'cli/package.json'")
  })
})
