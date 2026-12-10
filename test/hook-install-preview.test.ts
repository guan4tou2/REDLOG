import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'

// D8: the "record my terminal" flow shows which of the operator's files an
// install will change, and the lines it adds, before it changes anything.
// `previewHookInstall` re-derives that from the same helpers install uses, so
// the cases below hold the two together: every fixture is previewed, then
// installed, and what the install did to the files must be what was said.
//
// No interactive shell is started. The zsh case asks `zsh -c` where .zshrc
// lives, as install does; with no zsh the answer is a guess, which these
// cases do not depend on.

const posix = requires('posix-shell')

let home: string
let hooks: typeof import('../src/core/hooks-manager')
const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ZDOTDIR: process.env.ZDOTDIR }
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!

const file = (rel: string): string => path.join(home, rel)
const write = (rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(file(rel)), { recursive: true })
  fs.writeFileSync(file(rel), text)
}
const MARKER = '# RedLog shell hook'
const OWN = 'alias mine=true\n'
/** What the retired bash install appended, byte for byte (retired-hook-line.test.ts). */
const retiredBlock = (): string => `\n${MARKER}\nsource ${home}/.redlog/shell-preexec-hook.sh\n`
const LOGIN_LINE = (dest: string): string =>
  `if [ -n "\${BASH_VERSION:-}" ]; then case $- in *i*) . "${dest}" ;; esac; fi`

/** Every file directly under HOME and its text; directories are not listed. */
function topLevel(): Map<string, string> {
  const out = new Map<string, string>()
  for (const e of fs.readdirSync(home, { withFileTypes: true })) {
    if (e.isFile()) out.set(e.name, fs.readFileSync(file(e.name), 'utf8'))
  }
  return out
}
const nameOf = (tilde: string): string => tilde.replace(/^~\//, '')

/** Preview, install, then compare. Returns the preview for further asserts. */
function previewThenInstall(id: string): import('../src/core/hook-install-preview').HookInstallPreview {
  const plan = hooks.previewHookInstall(id)
  expect(plan).not.toBeNull()
  const before = topLevel()
  const redlogDirBefore = fs.existsSync(file('.redlog'))
  expect(redlogDirBefore).toBe(false) // a preview wrote nothing, not even ~/.redlog
  const r = hooks.installHook(id)
  expect(r.success, r.message).toBe(true)
  const after = topLevel()
  const named = new Set([...plan!.changes.map((c) => nameOf(c.file)), ...plan!.removes.map(nameOf)])
  for (const c of plan!.changes) {
    const name = nameOf(c.file)
    // (1) the install appended exactly the lines that were shown
    expect(after.get(name)?.endsWith(`\n${c.lines.join('\n')}\n`), `${name} ends with the previewed lines`).toBe(true)
    // (2) a file said to be created did not exist, and does now
    if (c.creates) expect(before.has(name), `${name} did not exist`).toBe(false)
    else expect(before.has(name), `${name} existed`).toBe(true)
  }
  // (3) nothing else at the top level changed or appeared
  for (const [name, text] of after) {
    if (named.has(name)) continue
    expect(before.get(name), `${name} was not in the preview`).toBe(text)
  }
  for (const name of before.keys()) {
    if (!named.has(name)) expect(after.has(name), `${name} is still there`).toBe(true)
  }
  return plan!
}

async function load(): Promise<void> {
  vi.resetModules()
  hooks = await import('../src/core/hooks-manager')
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-preview-')))
  process.env.HOME = home
  process.env.USERPROFILE = home
  // test/setup.ts points ZDOTDIR at an empty directory; a terminal's zsh would
  // get none here.
  delete process.env.ZDOTDIR
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor)
  vi.doUnmock('../src/core/powershell-policy')
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  fs.rmSync(home, { recursive: true, force: true })
})

posix.describe('previewing a zsh install', () => {
  beforeEach(load)

  it('names a .zshrc that does not exist yet, with the lines install will add, and writes nothing', () => {
    const dest = hooks.getHookInstallPlan('shell-zsh')![0].target
    expect(dest.startsWith(`${home}/.redlog/`)).toBe(true)
    const plan = hooks.previewHookInstall('shell-zsh')
    expect(plan?.changes).toEqual([{ file: '~/.zshrc', creates: true, lines: [MARKER, `source ${dest}`] }])
    expect(plan?.removes).toEqual([])
    expect(fs.existsSync(file('.zshrc'))).toBe(false)
    expect(fs.existsSync(file('.redlog'))).toBe(false)
    previewThenInstall('shell-zsh')
  })

  it('says the file exists when the operator already has one', () => {
    write('.zshrc', OWN)
    const plan = previewThenInstall('shell-zsh')
    expect(plan.changes).toHaveLength(1)
    expect(plan.changes[0].creates).toBe(false)
    expect(fs.readFileSync(file('.zshrc'), 'utf8').startsWith(OWN)).toBe(true)
  })

  it('has nothing to change once the hook is installed', () => {
    expect(hooks.installHook('shell-zsh').success).toBe(true)
    expect(hooks.previewHookInstall('shell-zsh')).toEqual(expect.objectContaining({ changes: [], removes: [] }))
  })
})

posix.describe('previewing a bash install', () => {
  beforeEach(load)

  it('creates both files when the operator has no login file', () => {
    const dest = hooks.getHookInstallPlan('shell-bash')![0].target
    const plan = previewThenInstall('shell-bash')
    expect(plan.changes.map((c) => [c.file, c.creates])).toEqual([['~/.bashrc', true], ['~/.bash_profile', true]])
    expect(plan.changes[0].lines).toEqual([MARKER, `source ${dest}`])
    expect(plan.changes[1].lines).toEqual([MARKER, LOGIN_LINE(dest)])
  })

  it('adds one file when the login file already loads .bashrc', () => {
    write('.profile', 'if [ -f ~/.bashrc ]; then . ~/.bashrc; fi\n')
    const plan = previewThenInstall('shell-bash')
    expect(plan.changes.map((c) => c.file)).toEqual(['~/.bashrc'])
  })

  it('adds the login block to the login file bash reads when it does not load .bashrc', () => {
    write('.profile', 'export PATH="$HOME/bin:$PATH"\n')
    const plan = previewThenInstall('shell-bash')
    expect(plan.changes.map((c) => [c.file, c.creates])).toEqual([['~/.bashrc', true], ['~/.profile', false]])
  })

  it('names the file a retired block is taken out of', () => {
    write('.bashrc', OWN + retiredBlock())
    const plan = previewThenInstall('shell-bash')
    expect(plan.removes).toEqual(['~/.bashrc'])
    expect(plan.changes[0]).toEqual(expect.objectContaining({ file: '~/.bashrc', creates: false }))
  })

  // The `gone` parameter of rcLayout exists for this: install deletes a login
  // file that held only the retired block BEFORE it looks for the file bash
  // reads, so the next one in line gets the login block. A preview that read
  // the layout first would name the file that is about to disappear.
  it('names .profile, not the .bash_profile install deletes, when that held only the retired block', () => {
    write('.bash_profile', retiredBlock())
    write('.profile', 'export PATH="$HOME/bin:$PATH"\n')
    const plan = previewThenInstall('shell-bash')
    expect(plan.removes).toEqual(['~/.bash_profile'])
    expect(plan.changes.map((c) => c.file)).toEqual(['~/.bashrc', '~/.profile'])
    expect(fs.existsSync(file('.bash_profile'))).toBe(false)
  })
})

describe('what a preview does not cover', () => {
  beforeEach(load)

  it('is null for an id it does not know', () => {
    expect(hooks.previewHookInstall('no-such-hook')).toBeNull()
  })

  it('is null for a hook installed by hand', () => {
    // The built-in registry has no settings-file hook; the manual ones are the
    // mitmproxy addon and the WSL row.
    expect(hooks.previewHookInstall('mitmproxy')).toBeNull()
    expect(hooks.previewHookInstall('shell-wsl')).toBeNull()
  })

  it('is null for an rc-file install on Windows, which install refuses', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    expect(hooks.previewHookInstall('shell-zsh')).toBeNull()
    expect(hooks.previewHookInstall('shell-bash')).toBeNull()
  })

  it('is null for a profile install off Windows', () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    expect(hooks.previewHookInstall('shell-powershell')).toBeNull()
  })
})

// Run as the Windows platform it is written for, the way
// powershell-profile-roundtrip.test.ts does, so every OS checks it.
describe('previewing a PowerShell profile install', () => {
  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.resetModules()
    // Ask PowerShell nothing: it answers with the real profile, not this HOME.
    vi.doMock('../src/core/powershell-policy', async (orig) => ({
      ...(await orig<typeof import('../src/core/powershell-policy')>()),
      readProfilePath: () => null
    }))
    hooks = await import('../src/core/hooks-manager')
  })

  const wps = (): string => path.join(home, 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1')

  it('names a profile that does not exist, with the marker and the dot-source line, and writes nothing', () => {
    const plan = hooks.previewHookInstall('shell-powershell')
    const first = plan!.changes[0]
    expect(first.file.endsWith('Microsoft.PowerShell_profile.ps1')).toBe(true)
    expect(first.creates).toBe(true)
    expect(first.lines).toEqual(['# RedLog PowerShell hook', '. "$HOME\\.redlog\\shell-hook.ps1"'])
    expect(plan).toEqual(expect.objectContaining({ removes: [], guessed: false }))
    expect(fs.existsSync(path.join(home, 'Documents'))).toBe(false)
    expect(fs.existsSync(file('.redlog'))).toBe(false)
  })

  it('says the profile exists when the operator has one, and install appends the lines shown', () => {
    fs.mkdirSync(path.dirname(wps()), { recursive: true })
    fs.writeFileSync(wps(), 'Set-Alias ll Get-ChildItem\r\n')
    const plan = hooks.previewHookInstall('shell-powershell')!
    expect(plan.changes[0].creates).toBe(false)
    expect(hooks.installHook('shell-powershell').success).toBe(true)
    expect(fs.readFileSync(wps(), 'utf8')).toBe(`Set-Alias ll Get-ChildItem\r\n${plan.changes[0].lines.join('\r\n')}\r\n`)
  })

  it('has nothing to change once the line is in the profile', () => {
    expect(hooks.installHook('shell-powershell').success).toBe(true)
    expect(hooks.previewHookInstall('shell-powershell')?.changes).toEqual([])
  })
})
