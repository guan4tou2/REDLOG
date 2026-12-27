import { resolve } from 'path'
import { readFileSync } from 'fs'
import { execFileSync } from 'node:child_process'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { buildVariantFromEnv, VARIANT_FILE } from './scripts/build-variant.mjs'

// release unless REDLOG_SMOKE_BUILD=1 is set for this build (scripts/build-variant.mjs).
// One value feeds both the main bundle's define and the file the release
// verifier reads back out of the package, so the two cannot disagree.
const buildVariant = buildVariantFromEnv(process.env)
const writeBuildVariant = {
  name: 'redlog:build-variant',
  generateBundle(this: { emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string }) {
    this.emitFile({ type: 'asset', fileName: VARIANT_FILE.replace(/^out\/main\//, ''), source: `${JSON.stringify({ variant: buildVariant })}\n` })
  }
}

const pkgVersion = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf-8')).version
const buildId = (() => {
  try {
    const options = { cwd: __dirname, encoding: 'utf8' as const, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'] }
    const commit = execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], options).trim()
    const changed = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], options).trim()
    return `${commit}${changed ? '+local' : ''}`
  } catch { return 'unknown' }
})()


// @fontsource ships every face twice: woff2 first, woff as a fallback for
// browsers from before 2018. Electron is Chromium, which has supported woff2
// since 36, so the fallback is never requested — it is 5.4 MB of installer
// weight for a code path that cannot execute. Strip the second `src` entry
// before Vite resolves the url() and the file is never emitted.
const dropLegacyWoff = {
  name: 'redlog:drop-legacy-woff',
  // Ahead of vite:css, which resolves url() into emitted assets.
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!id.includes('@fontsource') || !id.endsWith('.css')) return null
    const out = code.replace(/,\s*url\([^)]+\.woff\)\s*format\(['"]woff['"]\)/g, '')
    return out === code ? null : { code: out, map: null }
  }
}

/** src/core/db/sqlite-uri-env.ts must run before better-sqlite3 loads. The
 *  bundle hoists every external require above the code it inlines, so the
 *  module is kept in a chunk of its own, which the entry requires first
 *  (test/sqlite-uri-entries.test.ts runs the built entries to check). The
 *  workers' build has the same rule (electron.worker.config.ts). */
function sqliteUriEnvChunk(id: string): string | undefined {
  return /[\\/]src[\\/]core[\\/]db[\\/]sqlite-uri-env\.ts$/.test(id) ? 'sqlite-uri-env' : undefined
}

/** src/main/ipc/first-sight.ts must put its web-contents-created listener on
 *  before any dependency's import-time code runs. It gets a chunk of its own
 *  for the same reason, required right after sqlite-uri-env's
 *  (test/first-sight-entry.test.ts reads the built entry to check). */
function mainChunk(id: string): string | undefined {
  if (/[\\/]src[\\/]main[\\/]ipc[\\/]first-sight\.ts$/.test(id)) return 'first-sight'
  return sqliteUriEnvChunk(id)
}

export default defineConfig(({ command }) => ({
  main: {
    plugins: [externalizeDepsPlugin(), writeBuildVariant],
    define: { __APP_VERSION__: JSON.stringify(pkgVersion), __REDLOG_SMOKE_BUILD__: JSON.stringify(buildVariant === 'smoke') },
    // Rolldown (Vite 8) only emits "use strict" in CommonJS output when the
    // source has it, and the TypeScript sources do not; Rollup always did.
    build: {
      // The dev command builds the worker entries before electron-vite starts.
      emptyOutDir: command !== 'serve',
      rollupOptions: { output: { strict: true, manualChunks: mainChunk } }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      // Each preload is one self-contained file. A sandboxed preload can
      // require only 'electron' and a few built-ins, so a chunk the two
      // entries share (gated-ipc.ts, #315 item 9) would leave window.redlog
      // undefined in the real app. test/preload-bundle.test.ts checks it.
      isolatedEntries: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          overlay: resolve(__dirname, 'src/preload/overlay.ts')
        },
        output: { strict: true }
      }
    }
  },
  renderer: {
    plugins: [react(), dropLegacyWoff],
    define: { __APP_VERSION__: JSON.stringify(pkgVersion), __APP_BUILD__: JSON.stringify(buildId) },
    build: {
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'src/renderer/index.html'),
          overlay: resolve(__dirname, 'src/renderer/overlay.html')
        },
        output: {
          manualChunks(id) {
            if (id.includes('@xterm/xterm') || id.includes('@xterm/')) return 'vendor-xterm'
            if (id.includes('@fontsource/')) return 'vendor-fonts'
            if (id.includes('@tanstack/react-virtual')) return 'vendor-virtual'
          }
        }
      }
    }
  }
}))
