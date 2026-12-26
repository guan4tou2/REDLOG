import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { FullConfig, Reporter, Suite, TestCase } from '@playwright/test/reporter'
import { REPO_ROOT } from './trace-paths'

// CI retries a failed e2e test once (playwright.config.ts). A test that fails
// its first attempt and passes the retry is green, and that hides a regression:
// the project rule is that a test failing its first attempt in two runs is one.
// So every such test is listed where it cannot be missed: a `::warning::`
// annotation on the run, a table in the job summary, and
// test-results/e2e-flaky.json, which CI uploads on every run (also when the
// list is empty, so a missing file means the reporter did not run).

export const FLAKY_FILE = join(REPO_ROOT, 'test-results', 'e2e-flaky.json')

export interface FlakyEntry {
  file: string
  line: number
  title: string
  attempts: number
  firstError: string
}

export function flakyEntries(suite: Suite): FlakyEntry[] {
  return suite.allTests()
    .filter((t: TestCase) => t.outcome() === 'flaky')
    .map((t: TestCase) => {
      const failed = t.results.find((r) => r.status !== 'passed' && r.status !== 'skipped')
      const message = failed?.errors[0]?.message ?? failed?.error?.message ?? `status ${failed?.status ?? '?'}`
      return {
        file: relative(REPO_ROOT, t.location.file).split('\\').join('/'),
        line: t.location.line,
        title: t.titlePath().slice(2).join(' › '),
        attempts: t.results.length,
        // eslint-disable-next-line no-control-regex
        firstError: message.replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0].slice(0, 300),
      }
    })
}

export default class FlakyReporter implements Reporter {
  private suite: Suite | undefined

  onBegin(_config: FullConfig, suite: Suite): void {
    this.suite = suite
  }

  onEnd(): void {
    if (!this.suite) return
    const flaky = flakyEntries(this.suite)
    mkdirSync(dirname(FLAKY_FILE), { recursive: true })
    writeFileSync(FLAKY_FILE, JSON.stringify({ count: flaky.length, tests: flaky }, null, 2) + '\n')
    if (flaky.length === 0) return

    console.log(`\nFLAKY: ${flaky.length} test(s) failed the first attempt and passed on retry. Treat a second sighting as a regression:`)
    for (const f of flaky) console.log(`  ${f.file}:${f.line} ${f.title}\n      first attempt: ${f.firstError}`)

    if (process.env.GITHUB_ACTIONS === 'true') {
      const esc = (s: string): string => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
      for (const f of flaky) {
        console.log(`::warning file=${f.file},line=${f.line},title=Flaky e2e test (passed on retry)::${esc(`${f.title}: ${f.firstError}`)}`)
      }
    }
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (summary) {
      const cell = (s: string): string => s.replace(/\|/g, '\\|')
      const rows = flaky.map((f) => `| \`${f.file}:${f.line}\` | ${cell(f.title)} | ${f.attempts} | ${cell(f.firstError)} |`)
      appendFileSync(summary, [
        `### Flaky e2e tests: ${flaky.length}`,
        '',
        'Failed the first attempt, passed on retry. The job is green; the test is not.',
        '',
        '| Test | Title | Attempts | First attempt error |',
        '| --- | --- | ---: | --- |',
        ...rows,
        '',
      ].join('\n'))
    }
  }

  printsToStdio(): boolean {
    return false
  }
}
