import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

// #175: what RedLog changed on this machine, in one list, and one Restore.
// The list is read the way removal reads the files, so the test holds the
// two together: what is listed is what Restore takes out, and nothing the
// operator wrote goes with it. rc-file hooks are POSIX-only; PowerShell
// profiles and WSL are checked on Windows (#163).

describe.skipIf(process.platform === 'win32')('the local footprint', () => {
  let home: string
  let restoreEnv: () => void
  let hooks: typeof import('../src/core/hooks-manager')
  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-footprint-'))
    const prev = { h: process.env.HOME, u: process.env.USERPROFILE, z: process.env.ZDOTDIR }
    process.env.HOME = home
    process.env.USERPROFILE = home
    delete process.env.ZDOTDIR
    restoreEnv = () => { process.env.HOME = prev.h; process.env.USERPROFILE = prev.u; if (prev.z !== undefined) process.env.ZDOTDIR = prev.z }
    vi.resetModules()
    hooks = await import('../src/core/hooks-manager')
  })
  afterEach(() => { restoreEnv(); fs.rmSync(home, { recursive: true, force: true }) })

  it('is empty on a machine RedLog has not touched', () => {
    expect(hooks.localFootprint()).toEqual({ hooks: [], hookDir: null, ca: null })
  })

  it('names each file that carries a hook line, and the hook copies', () => {
    fs.writeFileSync(path.join(home, '.bashrc'), 'alias ll="ls -l"\n')
    expect(hooks.installHook('shell-bash').success).toBe(true)
    expect(hooks.installHook('shell-zsh').success).toBe(true)
    const fp = hooks.localFootprint()
    const byId = Object.fromEntries(fp.hooks.map((h) => [h.id, h.files]))
    expect(byId['shell-zsh']).toEqual(['~/.zshrc'])
    expect(byId['shell-bash']?.length).toBeGreaterThan(0)
    expect(byId['shell-bash']!.every((f) => f.startsWith('~/.'))).toBe(true)
    expect(fp.hookDir).toBe('~/.redlog')
  })

  it('Restore takes every line out, keeps the operator\'s own, and then lists nothing', () => {
    fs.writeFileSync(path.join(home, '.bashrc'), 'alias ll="ls -l"\n')
    hooks.installHook('shell-bash')
    hooks.installHook('shell-zsh')
    const r = hooks.restoreLocalFootprint()
    expect(r.removed.sort()).toEqual(['shell-bash', 'shell-zsh'])
    expect(r.footprint.hooks).toEqual([])
    expect(fs.readFileSync(path.join(home, '.bashrc'), 'utf8')).toContain('alias ll="ls -l"')
    // The rc the install created held nothing else, so it is gone, not left empty.
    expect(fs.existsSync(path.join(home, '.zshrc'))).toBe(false)
    // Kept, as the uninstaller keeps it: it can hold commands not yet delivered.
    expect(r.footprint.hookDir).toBe('~/.redlog')
  })
})
