// Where the main thread's time went, for the perf-200k job (e2e/main-thread-200k.spec.ts).
// Off unless REDLOG_PERF_MARKS=1: then each marked call of 5 ms or more, and
// each point, is kept on `globalThis.__redlogPerfMarks` with its start on the
// process's performance clock, so a long event-loop delay the job sees can
// be matched to the call that ran in it.
const ON = typeof process !== 'undefined' && process.env.REDLOG_PERF_MARKS === '1'
const MAX = 5_000
type Mark = { label: string; at: number; ms: number }
const marks: Mark[] = ON ? ((globalThis as { __redlogPerfMarks?: Mark[] }).__redlogPerfMarks ??= []) : []

/** Run `run`, and keep its duration under `label` when marks are on. */
export function marked<T>(label: string, run: () => T): T {
  if (!ON) return run()
  const at = performance.now()
  try { return run() } finally {
    const ms = performance.now() - at
    if (ms >= 5 && marks.length < MAX) marks.push({ label, at, ms })
  }
}

/** Keep that `label` happened now. */
export function point(label: string): void {
  if (ON && marks.length < MAX) marks.push({ label, at: performance.now(), ms: 0 })
}
