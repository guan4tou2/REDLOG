// What hooks/mitmproxy-addon.py sends as `data` for a request, by running the
// addon's own `request` hook under Python (test/fixtures/mitm-request-payload.py).
// Tests that need the producer's real payload shape use this instead of
// writing the shape by hand.
//
// One Python process serves every group in a call, each group with its own
// settings, so a test file that needs several settings starts Python once.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface RequestCase { contentType: string; body: Buffer; url?: string }
export type RequestResult = { data: Record<string, unknown> } | { error: string }
/** Cases run under one set of addon settings, set over the inherited environment. */
export interface RequestGroup { cases: RequestCase[]; env?: Record<string, string> }
type Opts = { addon?: string; python?: string }

const ROOT = path.resolve(__dirname, '..', '..')
/** The fixture prints every thread's stack and exits after this long, so a
 *  stall reports where it was; the process is killed only if that fails. A
 *  call normally takes well under a second. */
const WATCHDOG_S = 30
const TIMEOUT_MS = 45_000

/** Why a run did not exit 0, with timeout, signal and exit status told apart. */
function failure(run: ReturnType<typeof spawnSync>, ms: number): string {
  const stderr = String(run.stderr ?? '').trim()
  const tail = stderr ? `\n${stderr.slice(-4000)}` : ' (no stderr)'
  const code = (run.error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ETIMEDOUT') return `addon fixture timed out after ${ms} ms (limit ${TIMEOUT_MS} ms) and was killed with ${run.signal ?? 'SIGTERM'}${tail}`
  if (run.error) return `addon fixture could not run: ${run.error.message}${tail}`
  if (run.signal) return `addon fixture was ended by signal ${run.signal} after ${ms} ms${tail}`
  return `addon fixture exited with status ${run.status} after ${ms} ms${tail}`
}

export function runAddonGroups(groups: RequestGroup[], opts: Opts = {}): { python: string; groups: RequestResult[][] } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-addon-home-'))
  try {
    const input = { groups: groups.map(g => ({ env: g.env ?? {}, cases: g.cases.map(c => ({ content_type: c.contentType, body_b64: c.body.toString('base64'), ...(c.url ? { url: c.url } : {}) })) })) }
    const started = Date.now()
    const run = spawnSync(opts.python ?? 'python3', ['-I', path.join(ROOT, 'test', 'fixtures', 'mitm-request-payload.py'), opts.addon ?? path.join(ROOT, 'hooks', 'mitmproxy-addon.py'), String(WATCHDOG_S)], {
      input: JSON.stringify(input),
      encoding: 'utf8', timeout: TIMEOUT_MS, env: { ...process.env, HOME: home, USERPROFILE: home }, maxBuffer: 64 * 1024 * 1024
    })
    if (run.status !== 0 || run.error) throw new Error(failure(run, Date.now() - started))
    const out = JSON.parse(run.stdout) as { python: string; groups: Array<{ results: RequestResult[] }> }
    return { python: out.python, groups: out.groups.map(g => g.results) }
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
}

export function runAddonRequests(cases: RequestCase[], opts: Opts & { env?: Record<string, string> } = {}): { python: string; results: RequestResult[] } {
  const { python, groups } = runAddonGroups([{ cases, env: opts.env }], opts)
  return { python, results: groups[0] }
}
