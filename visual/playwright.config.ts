import { defineConfig } from '@playwright/test'

// Independent Chromium-only suite. Never load the desktop e2e config.
export default defineConfig({
  testDir: '.',
  testMatch: 'controls.spec.ts',
  workers: 1,
  forbidOnly: true,
  reporter: 'list',
  updateSnapshots: 'none',
  outputDir: '../test-results/visual',
  snapshotPathTemplate: '{testDir}/baselines/{platform}/{arg}{ext}',
  expect: { toHaveScreenshot: { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.0005 } },
  use: {
    browserName: 'chromium', headless: true, baseURL: 'http://127.0.0.1:4389',
    viewport: { width: 800, height: 500 }, deviceScaleFactor: 1,
    reducedMotion: 'reduce', screenshot: 'only-on-failure'
  },
  webServer: { command: 'npm run visual:preview', cwd: '..', url: 'http://127.0.0.1:4389', reuseExistingServer: false }
})
