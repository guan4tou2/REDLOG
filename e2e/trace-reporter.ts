import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter'
import { REPO_ROOT, TRACE_ACTIVE_ENV, TRACE_ROOT, traceDirFor } from './trace-paths'

// Keeps the Electron traces of a spec file with a failing test and deletes the
// rest (`retain-on-failure`, per spec file). Per file and not per test because
// most files share one app across their tests (launched in beforeAll), so a
// trace covers every test that ran in that app.
//
// Every attempt counts: in CI a failed test is retried once, and a file whose
// test failed the first attempt and passed the retry keeps its traces too
// (both attempts, named by worker).
export default class TraceReporter implements Reporter {
  private readonly failed = new Set<string>()

  // Tracing is on only while this reporter runs. A run that replaces the
  // configured reporters (`--reporter=list,json`, as both install-smoke
  // workflows do) has nothing to delete the traces of passing files, and
  // uploaded them: one carried the runner's real egress address. The runner
  // creates reporters before it forks the workers, which inherit this.
  constructor() {
    process.env[TRACE_ACTIVE_ENV] = '1'
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status !== 'passed' && result.status !== 'skipped') this.failed.add(traceDirFor(test.location.file))
  }

  onEnd(): void {
    if (!existsSync(TRACE_ROOT)) return
    const kept: string[] = []
    for (const name of readdirSync(TRACE_ROOT)) {
      const dir = join(TRACE_ROOT, name)
      if (!this.failed.has(dir)) {
        rmSync(dir, { recursive: true, force: true })
        continue
      }
      for (const file of readdirSync(dir)) kept.push(relative(REPO_ROOT, join(dir, file)))
    }
    if (kept.length === 0) return
    console.log(`\nElectron traces kept for the failing spec files (open with \`npx playwright show-trace <zip>\`):`)
    for (const file of kept) console.log(`  ${file}`)
  }

  printsToStdio(): boolean {
    return false
  }
}
