import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'

/** As in electron.vite.config.ts: the module that turns on SQLite URIs gets a
 *  chunk of its own, which each worker requires before better-sqlite3. */
function sqliteUriEnvChunk(id: string): string | undefined {
  return /[\\/]src[\\/]core[\\/]db[\\/]sqlite-uri-env\.ts$/.test(id) ? 'sqlite-uri-env' : undefined
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: { __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync('package.json', 'utf8')).version) },
    build: {
      emptyOutDir: false,
      rollupOptions: {
        input: {
          'bundle-import-worker': resolve('src/main/services/bundle-import-worker.ts'),
          'bundle-reexport-worker': resolve('src/main/services/bundle-reexport-worker.ts'),
          'export-worker': resolve('src/main/services/export-worker.ts'),
          'integrity-worker': resolve('src/main/services/integrity-worker.ts'),
          'query-worker': resolve('src/main/services/query-worker.ts')
        },
        output: { strict: true, manualChunks: sqliteUriEnvChunk }
      }
    }
  }
})
