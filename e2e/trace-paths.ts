import { join, relative } from 'node:path'

// Where e2e/helpers.ts writes the Playwright trace of each Electron launch, and
// where e2e/trace-reporter.ts deletes the ones a passing spec file left.
//
// Playwright's own `use.trace` / `use.screenshot` cover only the contexts its
// `page` and `context` fixtures open. `_electron.launch()` makes a context of
// its own that the artifacts recorder never sees, so in this suite those two
// options record nothing. The helper starts the trace itself.

export const REPO_ROOT = join(__dirname, '..')
export const TRACE_ROOT = join(REPO_ROOT, 'test-results', 'e2e-traces')

/** One directory per spec file: `e2e/app-shell.spec.ts` becomes `app-shell.spec.ts`. */
export function traceDirFor(specFile: string): string {
  const rel = relative(join(REPO_ROOT, 'e2e'), specFile).split(/[\\/]/).join('__')
  return join(TRACE_ROOT, rel)
}
