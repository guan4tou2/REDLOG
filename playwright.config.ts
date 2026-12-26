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
  // Two workers in CI, one locally. Two launches do not share anything: each
  // has its own temp HOME, and its userData and single-instance lock inside
  // it (main/index.ts under REDLOG_E2E), and each worker asks for its own API
  // and managed-proxy ports (e2e/ports.ts). Spec files run whole on one worker,
  // in order, so the tests of a file still share their app. One worker for a
  // packaged app (the install smokes), which is installed once per machine.
  workers: process.env.CI && !process.env.REDLOG_PACKAGED_APP ? 2 : 1,
  // No `webServer` — Electron is launched inside each test via
  // `_electron.launch(...)`, not by Playwright's dev-server helper.
})
