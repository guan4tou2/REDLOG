import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8')

// #132. The bridge contract lived in `env.d.ts`, a global script under
// `skipLibCheck`, so tsc never checked the contract itself: a member declared
// twice and a type that did not exist (it resolved to `any`) both sat in it.
// It is a module now, and these hold it there.
describe('renderer bridge contract', () => {
  it('is a checked module, not a declaration file', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/preload/api-contract.ts'))).toBe(true)
    expect(read('src/preload/api-contract.ts')).toMatch(/^export interface RedLogAPI \{/m)
  })

  it('leaves env.d.ts only the build globals and the Window binding', () => {
    const env = read('src/renderer/src/env.d.ts')
    expect(env.match(/^(?:interface|type) \w+/gm)).toEqual(['interface Window'])
    expect(env).toContain("redlog: import('../../preload/api-contract').RedLogAPI")
  })

  it('builds the bridge against the contract, so tsc compares the two', () => {
    const preload = read('src/preload/index.ts')
    expect(preload).toMatch(/^const api: RedLogAPI = \{/m)
    expect(preload).toMatch(/contextBridge\.exposeInMainWorld\('redlog', api\)/)
  })
})
