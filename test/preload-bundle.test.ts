import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import { requires } from './helpers/requires'

// The preloads run in Electron's sandbox, where require() reaches only
// 'electron' and a few built-ins. A preload that requires anything else (a
// chunk shared with the other preload, a package) throws at load, and the
// window gets no window.redlog: the app shows nothing. Unit tests mock the
// bridge and cannot see it, so the built files are read here.

const ROOT = path.resolve(__dirname, '..')
const PRELOADS = ['out/preload/index.js', 'out/preload/overlay.js']
// What Electron's sandboxed preload require() provides.
const SANDBOX_MODULES = new Set(['electron', 'events', 'timers', 'url', 'node:events', 'node:timers', 'node:url'])

const built = requires('built-main')
built.describe('the built preloads are self-contained', () => {
  built.it.each(PRELOADS)('%s requires only what a sandboxed preload can load', (rel) => {
    const file = path.join(ROOT, rel)
    expect(fs.existsSync(file), `${rel} missing; run \`npm run build\``).toBe(true)
    const text = fs.readFileSync(file, 'utf8')
    const required = [...text.matchAll(/\brequire\(\s*(['"`])([^'"`]+)\1\s*\)/g)].map((m) => m[2])
    expect(required).toContain('electron')
    expect(required.filter((m) => !SANDBOX_MODULES.has(m))).toEqual([])
    expect(text, 'a dynamic import() cannot load in the sandbox either').not.toMatch(/\bimport\(/)
  })

  built.it('emits no shared preload chunk', () => {
    const entries = fs.readdirSync(path.join(ROOT, 'out/preload'))
    expect(entries.filter((e) => !['index.js', 'overlay.js'].includes(e) && !e.endsWith('.map'))).toEqual([])
  })
})
