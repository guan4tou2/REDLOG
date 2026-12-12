import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/postcss'
import { resolve } from 'node:path'

// No app entry point, preload, project files or Electron process.
export default defineConfig({
  root: 'visual',
  plugins: [react()],
  define: { __APP_VERSION__: '"1.0.0"', __APP_BUILD__: '"preview"' },
  resolve: { alias: { '@ui': resolve('src/renderer/src') } },
  css: { postcss: { plugins: [tailwind({ base: resolve('visual') })] } },
  build: { outDir: resolve('test-results/visual-site'), emptyOutDir: true, reportCompressedSize: false },
  preview: { host: '127.0.0.1', port: 4389, strictPort: true }
})
