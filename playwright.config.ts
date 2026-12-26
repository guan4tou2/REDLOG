import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  // One retry in CI (owner decision), none locally. A test that fails its
  // first attempt in two runs is a regression (CLAUDE.md), and a retry that
  // passes reports it green, so e2e/flaky-reporter.ts lists every such test
  // in the job summary, as a warning annotation and in test-results/e2e-flaky.json.
  retries: process.env.CI ? 1 : 0,
  // `use.trace` / `use.screenshot` are not set: they record only the contexts
  // Playwright's own fixtures open, and every spec here launches Electron with
  // `_electron.launch()`, which they never see. e2e/helpers.ts traces each
  // launch itself; the trace reporter keeps the traces of failing spec files.
  reporter: [
    ['list'],
    ['./e2e/trace-reporter.ts'],
    ['./e2e/flaky-reporter.ts'],
    // In CI, a JUnit file per shard (uploaded with the failure artefacts): the
    // failure message, stack and timing of every case without the log.
    ...(process.env.CI ? [['junit', { outputFile: 'test-results/e2e-junit.xml' }] as const] : []),
  ],
  // One worker at a time — the Electron main process holds a
  // requestSingleInstanceLock and binds port 6660 for the RedLog API, so two
  // parallel _electron.launch() calls step on each other.
  workers: 1,
  // No `webServer` — Electron is launched inside each test via
  // `_electron.launch(...)`, not by Playwright's dev-server helper.
})
