import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { load } from 'js-yaml'
import { expect, it } from 'vitest'

it('packages the notices for renderer-only fonts and icons without duplicating their sources', () => {
  const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8')
  const { packages } = JSON.parse(read('package-lock.json'))
  const { extraResources } = load(read('electron-builder.yml')) as {
    extraResources: Array<{ from: string; to: string }>
  }
  // The notice file is named for the package; a scoped name keeps its scope
  // (`@phosphor-icons/react` would otherwise read as React's own notice).
  for (const [name, notice] of [
    ['@fontsource/jetbrains-mono', 'jetbrains-mono'], ['@fontsource/noto-sans-tc', 'noto-sans-tc'],
    ['@phosphor-icons/react', 'phosphor-icons-react']
  ] as const) {
    const dir = 'node_modules/' + name
    expect(packages[dir].dev, name).toBe(true)
    const from = dir + '/LICENSE'
    expect(statSync(resolve(__dirname, '..', from)).size).toBeGreaterThan(0)
    expect(extraResources).toContainEqual({ from, to: 'licenses/' + notice + '.txt' })
  }
})

it('no longer ships the Lucide notice or package', () => {
  const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8')
  const { packages } = JSON.parse(read('package-lock.json'))
  expect(packages['node_modules/lucide-react']).toBeUndefined()
  expect(read('electron-builder.yml')).not.toContain('lucide')
})
