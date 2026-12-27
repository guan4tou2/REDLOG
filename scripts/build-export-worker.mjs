import { build } from 'electron-vite'
import { resolve } from 'node:path'
import { access } from 'node:fs/promises'

await build({ configFile: resolve('electron.worker.config.ts') })
await Promise.all([
  access(resolve('out/main/bundle-import-worker.js')),
  access(resolve('out/main/bundle-reexport-worker.js')),
  access(resolve('out/main/export-worker.js')),
  access(resolve('out/main/integrity-worker.js')),
  access(resolve('out/main/query-worker.js'))
])
