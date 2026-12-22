// Spec 077 T002, slices B1 and B2a — the API exits carry no withheld row (FR-091).
//
// Six exits of the loopback API, each run against a generated project (the
// world and the oracle are in `no-withheld-world.ts`):
//   - `events`     GET  /api/events
//   - `search`     GET  /api/events/search?q=<a canary of the row>
//   - `http-body`  GET  /api/http-body/<sha>
//   - `har`        GET  /api/export/har
//   - `bundle`     POST /api/export/bundle
//   - `replay`     POST /api/terminal/replay
//
// Every exit asks `deliver` (T016: the five reads in `api-server.ts`, the bundle
// through `exportBundle`), so none carries a row the oracle withholds. The
// positive controls show the adapter reads what the exit carries.
//
// The `http-body` exit runs on worlds that hold at least one withheld sidecar
// body (`withWithheldSidecar`): it serves nothing else.
//
// The `replay` exit runs on recorded worlds (some rows are built-in terminal
// commands with a cast file) that hold at least one withheld recorded row.
//
// Attachments are checked on the file bundle in `no-withheld.property.test.ts`.
// The API bundle asks the same `withheldAttachments` (bundle-export.ts); it is
// not run with attachments here.
//
// The server is started once. Each world is its own temp project: it is seeded,
// opened with `configureApi` + `onApiProjectOpen` (which also swaps the token),
// read through the API, then closed with `onApiProjectClose` and torn down.
// Real HTTP on 127.0.0.1, nothing mocked.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { requires } from '../helpers/requires'
import type { DeliverableRow } from '../../src/core/delivery/deliver'

// Own HOME before api-server is imported: it resolves ~/.redlog/api-token once at
// module scope (same shape as test/api-entry-contract.test.ts). The helper and
// the server are imported after it, dynamically, so nothing is hoisted above it.
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-no-withheld-api-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

const sqlite = requires('better-sqlite3')
const listen = requires('listen')
const W = await import('./no-withheld-world')
const api = sqlite.ok ? await import('../../src/core/api-server') : null
type World = import('./no-withheld-world').World

type Call = (method: 'GET' | 'POST', route: string, body?: string) => Promise<{ status: number; text: string }>

interface Exit {
  name: string
  /** What the exit carries of row `i`. */
  carried: (world: World, i: number, row: DeliverableRow) => string[]
  /** Reads the exit for the whole project; returns the bytes it delivered. */
  read: (world: World, rows: DeliverableRow[], refs: Map<number, import('../../src/core/http-body-store').BodyRef>, call: Call) => Promise<string>
  /** The positive control checks more than this many canaries. */
  floor: (rows: DeliverableRow[]) => number
  /** The worlds this exit is run on, when not `worldArb(true)`. */
  worlds?: fc.Arbitrary<World>
  /** Runs after `seedProject`, before the project is opened. */
  prepare?: (world: World, dir: string) => void | Promise<void>
  /** The world the positive control runs on, when not the shared one. */
  control?: World
}

const bodyless = (world: World, i: number, row: DeliverableRow): string[] => W.secretsOf(world, i, row).filter((s) => s !== W.bodyText(i))

async function ok(call: Call, method: 'GET' | 'POST', route: string, status: number, body?: string): Promise<string> {
  const r = await call(method, route, body)
  if (r.status !== status) throw new Error(`${method} ${route.split('?')[0]} answered ${r.status}, not ${status}: ${r.text.slice(0, 200)}`)
  return r.text
}

/** A world with at least one sidecar body the oracle withholds. `/api/http-body`
 *  serves nothing else, and about one generated world in four has a sidecar body
 *  at all, so the shared generator alone gives this exit nothing to leak in 10
 *  runs (a coordinator probe over seed 20261204 counted 0). */
const withWithheldSidecar: fc.Arbitrary<World> = W.worldArb(true).filter((world) => {
  const own = W.oracle(world, W.buildRows(world))
  return world.rows.some((r, i) => r.body === 'sidecar' && W.isWithheld(own[i]))
})

/** A recorded world with at least one recorded row the oracle withholds. */
const withWithheldRecorded: fc.Arbitrary<World> = W.recordedWorldArb.filter((world) => {
  const own = W.oracle(world, W.buildRows(world))
  return world.rows.some((_, i) => W.isRecorded(world, i) && W.isWithheld(own[i]))
})

const EXITS: Exit[] = [
  {
    name: 'events',
    carried: bodyless,
    read: (_w, _r, _refs, call) => ok(call, 'GET', '/api/events?limit=1000', 200),
    floor: (rows) => rows.length / 2
  },
  {
    // One query per row, by one of its canaries. A canary is `cnry-r<i>-l<n>-z`
    // or `<key>-r<i>-z`: no colon (so it is not read as a condition), and the
    // FTS5 tokenizer splits it at `-` and `_` into a phrase that only that row
    // has, so the unquoted form finds the row it names.
    name: 'search',
    carried: bodyless,
    read: async (world, rows, _refs, call) => {
      const texts: string[] = []
      for (const [i, row] of rows.entries()) {
        const canary = bodyless(world, i, row)[0]
        if (canary === undefined) continue
        texts.push(await ok(call, 'GET', `/api/events/search?q=${encodeURIComponent(canary)}&limit=1000`, 200))
      }
      return texts.join('\n')
    },
    floor: (rows) => rows.length / 2
  },
  {
    name: 'http-body',
    worlds: withWithheldSidecar,
    carried: (world, i) => (world.rows[i].body === 'sidecar' ? [W.bodyText(i)] : []),
    read: async (_w, _rows, refs, call) => {
      const texts: string[] = []
      for (const ref of refs.values()) {
        // 404 is the answer for a body the export withholds; it carries nothing.
        const r = await call('GET', `/api/http-body/${ref.file.replace(/\.body$/, '')}`)
        if (r.status !== 200 && r.status !== 404) throw new Error(`GET /api/http-body answered ${r.status}: ${r.text.slice(0, 200)}`)
        texts.push(r.text)
      }
      return texts.join('\n')
    },
    floor: () => 0
  },
  {
    name: 'har',
    carried: W.harCarried,
    read: (_w, _r, _refs, call) => ok(call, 'GET', '/api/export/har?limit=50000', 200),
    floor: () => 0
  },
  {
    name: 'bundle',
    carried: (world, i, row) => W.secretsOf(world, i, row),
    read: async (_w, _r, _refs, call) => {
      const reply = JSON.parse(await ok(call, 'POST', '/api/export/bundle', 201, '{}')) as { outDir: string }
      return W.filesUnder(reply.outDir).map((p) => fs.readFileSync(p).toString('latin1')).join('\n')
    },
    floor: (rows) => rows.length / 2
  },
  {
    name: 'replay',
    worlds: withWithheldRecorded,
    control: W.asRecorded(W.everyExample(() => 'in', true)),
    prepare: W.seedRecording,
    carried: (world, i, row) => {
      if (!W.isRecorded(world, i)) return []
      const { command, stdout } = row.data as Record<string, unknown>
      return [command, stdout].filter((v): v is string => typeof v === 'string')
    },
    read: async (world, rows, _refs, call) => {
      const texts: string[] = []
      for (const [i, row] of rows.entries()) {
        if (!W.isRecorded(world, i)) continue
        // 404 is what a withheld row may be answered with; it carries nothing.
        const r = await call('POST', '/api/terminal/replay', JSON.stringify({ eventId: row.id }))
        if (r.status !== 200 && r.status !== 404) throw new Error(`POST /api/terminal/replay answered ${r.status}: ${r.text.slice(0, 200)}`)
        texts.push(r.text)
      }
      return texts.join('\n')
    },
    floor: (rows) => rows.filter((r) => r.agentType === 'shell' && r.data.subtype === 'command_end').length - 1
  }
]

let port = 0

/** One project, one pass over an exit, closed in every path. */
async function exitBytes(exit: Exit, world: World): Promise<{ rows: DeliverableRow[]; bytes: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-no-withheld-api-'))
  let opened = false
  try {
    const { rows, refs } = await W.seedProject(world, dir)
    await exit.prepare?.(world, dir)
    api!.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary' })
    api!.onApiProjectOpen()
    opened = true
    const token = api!.getApiToken()
    const call: Call = async (method, route, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body })
      })
      return { status: res.status, text: await res.text() }
    }
    return { rows, bytes: await exit.read(world, rows, refs, call) }
  } finally {
    if (opened) api!.onApiProjectClose()
    await W.teardownProject(dir)
  }
}

// The database must open, and the server must be able to listen.
const suite = sqlite.ok ? listen.describe : describe.skip

suite('the API exits (Spec 077 T002 slices B1 and B2a, T016)', () => {
  beforeAll(async () => { port = await api!.startApiServer(0) })
  afterAll(() => {
    api?.stopApiServer()
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  const shared = W.everyExample(() => 'in', true)

  for (const exit of EXITS) {
    it(`${exit.name} carries every row it should: positive control`, async () => {
      const control = exit.control ?? shared
      const { rows, bytes } = await exitBytes(exit, control)
      let checked = 0
      rows.forEach((row, i) => {
        for (const secret of exit.carried(control, i, row)) {
          expect(bytes.includes(secret), `${exit.name} does not carry ${secret} of ${row.id} (${control.rows[i].example.id})`).toBe(true)
          checked += 1
        }
      })
      expect(checked, `${exit.name}: nothing was checked`).toBeGreaterThan(exit.floor(rows))
    }, 120_000)
  }

  for (const exit of EXITS) {
    it(`T039: ${exit.name} omits private policy and selector text`, async () => {
      const machinePolicy = path.join(FAKE_HOME, '.redlog', 'delivery-exclude-rules.json')
      try {
        let privateTerms: string[] = []
        const { bytes } = await exitBytes({
          ...exit,
          prepare: async (world, dir) => {
            await exit.prepare?.(world, dir)
            privateTerms = await W.seedRulePrivacy(dir)
          }
        }, exit.control ?? shared)
        expect(privateTerms).toHaveLength(14)
        for (const term of privateTerms) expect(bytes).not.toContain(term)
        if (exit.name === 'events' || exit.name === 'bundle') expect(bytes).toContain('pattern_salted_sha256')
      } finally {
        fs.rmSync(machinePolicy, { force: true })
      }
    }, 120_000)
  }

  for (const exit of EXITS) {
    it(`T016: ${exit.name} carries no withheld row`, async () => {
      await W.failsOnlyWith(W.WithheldLeak, async () => {
        await fc.assert(fc.asyncProperty(exit.worlds ?? W.worldArb(true), async (world) => {
          const rows = W.buildRows(world)
          const own = W.oracle(world, rows)
          const result = await exitBytes(exit, world)
          W.assertNoLeak(exit.name, world, rows, own, result.bytes)
        }), { numRuns: 10, seed: 20261204, endOnFailure: true })
      })
    }, 300_000)
  }
})
