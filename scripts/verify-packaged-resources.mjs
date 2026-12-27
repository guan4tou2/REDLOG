#!/usr/bin/env node
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { verifyPackageVariant } from './verify-fuses.mjs'

//   npm run verify:package-resources [-- [--smoke] [<Resources dir>]]
//
// Checks a RELEASE package unless --smoke is passed. Only the install-smoke
// workflows pass it; release.yml must not (docs/releasing.md).
const args = process.argv.slice(2)
const unknownFlags = args.filter((a) => a.startsWith('--') && a !== '--smoke')
if (unknownFlags.length) throw new Error(`Unknown option ${unknownFlags.join(' ')}; usage: verify-packaged-resources.mjs [--smoke] [<Resources dir>]`)
const variant = args.includes('--smoke') ? 'smoke' : 'release'
const rootArg = args.find((a) => !a.startsWith('--'))

const roots = [
  'dist/mac-arm64/RedLog.app/Contents/Resources',
  'dist/mac/RedLog.app/Contents/Resources',
  'dist/win-unpacked/resources',
  'dist/linux-unpacked/resources',
  'dist/linux-arm64-unpacked/resources'
]
const root = rootArg ? path.resolve(rootArg) : roots.map((p) => path.resolve(p)).find((p) => fs.existsSync(p))
if (!root) throw new Error(`No unpacked package resources found under dist/ (${roots.join(', ')})`)

const required = [
  'hooks/shell-bash-hook.sh',
  'hooks/shell-zsh-hook.zsh',
  'hooks/shell-hook.ps1',
  'hooks/shell-common.sh',
  'hooks/redlog-session.py',
  // The output relay every POSIX adapter calls. Missing, `redlog-run` falls
  // through to running the command unrecorded — a degradation quiet enough
  // that only a packaged build would show it.
  'hooks/redlog-relay.py',
  'hooks/terminal_app.py',
  // The class policy both readers share. Missing, the relay cannot classify
  // and every command falls back to `native` — the adapter stops capturing
  // output with no error anywhere.
  'hooks/command-class.json',
  // Copied into every evidence bundle; an export refuses to run without it.
  'tools/redlog-verify.py',
  // The command-line client (D38) and the package.json it reads its version
  // from. Settings ▸ About prints this path.
  'cli/redlog-cli.js',
  'cli/package.json',
  'plugins/starter-pack/plugin.json',
]
// Every optional source package must be present but outside automatic discovery.
for (const provider of fs.readdirSync('optional-plugins', { withFileTypes: true }).filter(e => e.isDirectory())) {
  const prefix = `optional-ai/${provider.name}`
  required.push(`${prefix}/plugin.json`, `${prefix}/adapter.cjs`)
  const manifestPath = path.join(root, prefix, 'plugin.json')
  const codePath = path.join(root, prefix, 'adapter.cjs')
  if (fs.existsSync(manifestPath) && fs.existsSync(codePath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const hash = createHash('sha256').update(fs.readFileSync(codePath)).digest('hex')
    if (hash !== manifest.redlogAgent?.sha256) throw new Error(`Optional AI checksum mismatch: ${provider.name}`)
    if (fs.existsSync(path.join(root, 'plugins', manifest.id))) throw new Error(`Optional AI package is auto-discoverable: ${manifest.id}`)
  }
}
const forbidden = [
  'optional-ai/opencode',
  'plugins/official-ai-opencode',
  'hooks/__pycache__',
  'hooks/shell-preexec-hook.sh',
  'hooks/redlog-hook.zsh',
  'hooks/claude-code-hook.sh',
  // Copied the full-authority API token to a remote host.
  'hooks/vps-deploy.sh',
  'plugins/pack-ai-agents',
  // The capture packs were removed (#138 S1): their sources are built in, each
  // with its own project switch, and a leftover manifest would list a plugin
  // that gates nothing.
  'plugins/pack-host-monitors',
  'plugins/pack-windows-output',
  // The plugin code host was removed in Spec 027; its child script must not ship.
  'plugin-runner.js'
]

// MSBuild's intermediate tree (`build/**/obj`) from node-gyp builds. Nothing
// loads it, and its deepest files sat 139 characters below the install root,
// which an NSIS upgrade renames through MAX_PATH-bound calls.
const buildLeftovers = []
const walk = (dir, underBuild) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const child = path.join(dir, entry.name)
    if (underBuild && entry.name === 'obj') buildLeftovers.push(path.relative(root, child))
    else walk(child, underBuild || entry.name === 'build')
  }
}
const unpackedModules = path.join(root, 'app.asar.unpacked', 'node_modules')
if (fs.existsSync(unpackedModules)) walk(unpackedModules, false)

const missing = required.filter((item) => !fs.existsSync(path.join(root, item)))
const legacy = forbidden.filter((item) => fs.existsSync(path.join(root, item)))
if (missing.length || legacy.length || buildLeftovers.length) {
  if (missing.length) console.error(`Missing packaged resources: ${missing.join(', ')}`)
  if (legacy.length) console.error(`Removed resources still packaged: ${legacy.join(', ')}`)
  if (buildLeftovers.length) console.error(`Native build intermediates packaged: ${buildLeftovers.join(', ')}`)
  process.exit(1)
}

// The packaged client has to start from where it is installed and name this
// build: `help` reads no token and opens no connection. Run with the Node that
// runs this script, which is what an operator does too (RunAsNode is off).
const appVersion = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
const cliHelp = spawnSync(process.execPath, [path.join(root, 'cli', 'redlog-cli.js'), 'help'], { encoding: 'utf8' })
if (cliHelp.error || cliHelp.status !== 0 || !cliHelp.stdout.includes(`RedLog CLI v${appVersion}`)) {
  const said = cliHelp.error?.message ?? `${cliHelp.stderr}${cliHelp.stdout}`.trim().split('\n')[0]
  console.error(`Packaged CLI did not run, or names another version than ${appVersion}: ${said}`)
  process.exit(1)
}

if (variant === 'release') {
  const { listPackage } = createRequire(import.meta.url)('@electron/asar')
  const entries = listPackage(path.join(root, 'app.asar')).map(file => file.split(path.sep).join('/'))
  if (!entries.includes('/out/main/query-worker.js')) throw new Error('Missing query-worker.js in app.asar')
  // C3.2(a): the bundle import runs this entry as an Electron utility process.
  if (!entries.includes('/out/main/bundle-import-worker.js')) throw new Error('Missing bundle-import-worker.js in app.asar')
  if (entries.some(file => file.endsWith('/derived.db'))) throw new Error('Project derived.db shipped in app.asar')
}

if (process.platform === 'darwin' && root.endsWith('/Contents/Resources')) {
  // A launch from an unquarantined build folder also works with Electron's
  // stale linker signature. Verify the final bundle seal, including native
  // helpers, before treating it as an installable macOS candidate.
  const app = path.dirname(path.dirname(root))
  const signed = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' })
  if (signed.error || signed.status !== 0) {
    console.error(`Invalid macOS bundle signature: ${signed.error?.message ?? signed.stderr.trim()}`)
    process.exit(1)
  }
}

// The fuses electron-builder.yml asks for are in the binary that ships, not
// only in the config, and the binary and its main bundle are both the variant
// being checked: a release check fails on the inspect fuse being on and on a
// main bundle built with REDLOG_SMOKE_BUILD=1.
try {
  verifyPackageVariant(root, path.resolve('electron-builder.yml'), variant)
} catch (e) {
  console.error(e.message)
  process.exit(1)
}

console.log(`Packaged resource contract verified (${variant} build): ${root}`)
