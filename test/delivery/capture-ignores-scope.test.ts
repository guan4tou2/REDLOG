// Spec 077 T006 + T007 (FR-110): scope does not control capture.
//
// Two halves, because the invariant can be broken in two places.
//
// A1 is a name ratchet over the files an event is written through. FR-110 says
// an event from an enabled source is never refused, dropped, truncated or
// rewritten because of its scope relation — so no file on the write path may
// reach for the scope policy at all. The ratchet measures, from the text of
// src/**, which names each capture-path file binds from the scope modules, the
// delivery module and the four scope readers in config.ts, and compares them
// with the list below, which is what the code says today. It watches two ways,
// because an import has two ways to hide. By module: a binding from a watched
// module is recorded. By name: a name one of those modules exports is recorded
// wherever it is imported from, so a re-export is not a way around it
// (`src/core/alert/index.ts` re-exports `scopeSignalFor`). And an import that
// binds no name the loop could see — a namespace, a default, a dynamic
// `import()` or a bare `import '…'` — is recorded as `*`, because a namespace
// can reach every export the module has. Both directions fail:
//   - a binding that is not in the list is a scope dependency that was not
//     there. It is removed, or it is recorded here with the reason in the same
//     change, which is a decision, not a drift.
//   - an entry the code no longer has is a stale baseline. The test says to
//     delete it, so the list only ever shrinks and a freed edge cannot grow
//     back unseen.
// A text scan covers the same four scope strings in the capture-path files and
// in every hook and optional plugin, comments included: a producer that read
// the scope would be deciding what to send, which is the same defect one step
// earlier.
//
// A2 is the behaviour the ratchet is a proxy for. The same item is delivered by
// each door a row can arrive by, into four projects whose only difference is
// the target's relation to the scope, and what was stored is compared byte for
// byte. If any door consulted the scope, the four would not agree.
//
// What it cannot see: a renamed re-export (`export { scopeSignalFor as x }`), a
// call through a variable, a `require` of a computed path, and any producer
// outside `hooks/` and `optional-plugins/`. A2 covers the three doors that
// exist today; a fourth door added later is not covered until it is added here.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { importGraph } from '../helpers/import-graph'
import { repoRelative } from '../helpers/repo-path'
import { requires } from '../helpers/requires'
import { interceptHttp, openRuntime, storedRows, type Item, type StoredRow } from '../helpers/ingest-delivery'
import { loadConfig, snapshotScope } from '../../src/core/config'
import { classifyScope } from '../../src/core/scope-evaluator'

const ROOT = path.resolve(__dirname, '..', '..')
const sqlite = requires('better-sqlite3')

/** FR-110's write path: every file an event is written through. Spec 071's
 *  single entrance (`src/core/ingest/deliver.ts`) is added here when it lands;
 *  until then these are the doors and the writers behind them. */
const CAPTURE_PATH = [
  'src/core/ingest.ts',
  'src/core/db/event-write.ts',
  'src/core/api-server.ts',
  'src/core/spool-drain.ts',
  'src/core/spool-replay.ts',
  'src/main/services/tailer-host.ts',
  'src/main/services/agent-tailer.ts'
]

/** Every name bound from these modules is watched. */
const WATCHED_MODULES = [
  'src/core/scope-evaluator.ts',
  'src/core/alert/scope-signal.ts'
]

/** The delivery module does not exist yet; the rule applies when it does. */
const DELIVERY_PREFIX = 'src/core/delivery/'

/** From config.ts only these four, because the rest of it is not scope. */
const WATCHED_CONFIG_NAMES = ['snapshotScope', 'readProjectScope', 'readScopeFile', 'personalDomainsForScope']

interface Binding {
  file: string
  name: string
  from: string
  /** Why this one is allowed to be here. One line, in the test, not in a doc. */
  reason: string
}

/** What the code binds today. Measured on this commit; see the report. */
const BASELINE: Binding[] = [
  {
    file: 'src/core/ingest.ts',
    name: 'scopeSignalFor',
    from: 'src/core/alert/scope-signal.ts',
    reason: 'called after the insert, in the "scope dispatch" step; its result adds a scope_violation row and never decides whether this row is stored.'
  },
  {
    file: 'src/core/api-server.ts',
    name: 'snapshotScope',
    from: 'src/core/config.ts',
    reason: 'exportScopePolicy() for the export routes and the five reads; not on the POST /api/events or POST /api/marker path.'
  },
  {
    file: 'src/core/api-server.ts',
    name: 'deliver',
    from: 'src/core/delivery/deliver.ts',
    reason: 'called in the route blocks of the five API reads (T016), after the rows were read; the write routes (POST /api/events, /api/marker) never reach it.'
  },
  {
    file: 'src/core/api-server.ts',
    name: 'fileDeliveryMask',
    from: 'src/core/delivery/file-mask.ts',
    reason: 'GET /api/export/har builds the file masking policy after selecting captured rows. No capture route calls it.'
  },
  {
    file: 'src/core/api-server.ts',
    name: 'deliveryBasis',
    from: 'src/core/delivery/record.ts',
    reason: 'GET /api/export/har records the basis for the already-selected export.'
  },
  {
    file: 'src/core/api-server.ts',
    name: 'requestForRows',
    from: 'src/core/delivery/read-answer.ts',
    reason: 'builds the delivery request for rows a read already fetched; used only by the five API reads.'
  },
  {
    file: 'src/core/api-server.ts',
    name: 'collectDelivery',
    from: 'src/core/delivery/read-answer.ts',
    reason: 'drains what deliver yields into the read answer; used only by the five API reads.'
  }
]

const SCOPE_STRINGS = ['personalDomains', 'excludeTargets', 'scope.targets', 'excludeRules']

const key = (b: { file: string; name: string; from: string }): string => `${b.file} binds ${b.name} from ${b.from}`

/** Every name the three watched modules export, read from their text, mapped to
 *  the module it comes from. A capture-path file that binds one of these from
 *  ANY module under src/ is reading the scope, whether it came directly or
 *  through a re-export. */
function watchedExportNames(): Map<string, string> {
  const out = new Map<string, string>()
  for (const rel of WATCHED_MODULES) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)/gm)) out.set(m[1], rel)
  }
  return out
}

describe('capture ignores scope (FR-110)', () => {
  // T006 reads text only, so it needs no database and runs everywhere.
  describe('T006: no capture-path file depends on the scope policy', () => {
    it('every capture-path file still exists', () => {
      // A rename must not silently empty the list: an empty list passes both
      // directions of the ratchet and guards nothing.
      const missing = CAPTURE_PATH.filter((f) => !fs.existsSync(path.join(ROOT, f)))
      expect(missing, 'a capture-path file is gone; update CAPTURE_PATH').toEqual([])
    })

    it('the watched modules and config.ts still export the names the ratchet watches', () => {
      // A moved file must not empty the name list either: an empty list would
      // make every binding below look unrecorded, or nothing look watched.
      const byName = watchedExportNames()
      const silent = WATCHED_MODULES.filter((rel) => ![...byName.values()].includes(rel))
      expect(silent, 'a watched module exports nothing the ratchet can see; update WATCHED_MODULES').toEqual([])

      const text = fs.readFileSync(path.join(ROOT, 'src/core/config.ts'), 'utf8')
      const gone = WATCHED_CONFIG_NAMES.filter((n) => !new RegExp(`export function ${n}\\b`).test(text))
      expect(gone, 'update the watched names: config.ts no longer exports these').toEqual([])
    })

    it('binds exactly the recorded scope names, and no others', () => {
      const watched = new Set(WATCHED_MODULES)
      const byName = watchedExportNames()
      for (const n of WATCHED_CONFIG_NAMES) byName.set(n, 'src/core/config.ts')
      const measured: Array<{ file: string; name: string; from: string }> = []
      for (const edge of importGraph(ROOT)) {
        if (!CAPTURE_PATH.includes(edge.from) || edge.to === null) continue
        if (edge.typeOnly) continue
        const isDelivery = edge.to.startsWith(DELIVERY_PREFIX)
        const isWatchedModule = watched.has(edge.to)
        const isConfig = edge.to === 'src/core/config.ts'
        const reachesScope = isDelivery || isWatchedModule || isConfig

        // A namespace, default, dynamic or bare import binds no name the loop
        // below could see, and a namespace reaches every export of the module.
        if (reachesScope && (edge.names.length === 0 || edge.names.includes('*') || edge.names.includes('default'))) {
          measured.push({ file: edge.from, name: '*', from: edge.to })
        }
        for (const name of edge.names) {
          if (name === '*' || name === 'default') continue
          // Every name from a watched module or the delivery module, whatever
          // form it was exported in. From any other module, by name: a
          // re-export is the same dependency.
          if (isWatchedModule || isDelivery || byName.has(name)) measured.push({ file: edge.from, name, from: edge.to })
        }
      }
      const have = new Set(measured.map(key))
      const want = new Set(BASELINE.map(key))

      const unrecorded = [...have].filter((k) => !want.has(k)).sort()
      expect(unrecorded, 'a capture-path file now reads the scope policy; remove it, or record it in BASELINE with the reason in the same change').toEqual([])

      const stale = [...want].filter((k) => !have.has(k)).sort()
      expect(stale, 'stale baseline: delete this entry from BASELINE').toEqual([])
    })

    it('no capture-path file, hook or optional plugin names a scope field', () => {
      const files: string[] = [...CAPTURE_PATH]
      const walk = (rel: string): void => {
        const abs = path.join(ROOT, rel)
        if (!fs.existsSync(abs)) return
        for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
          if (entry.name === 'node_modules' || entry.name === '__pycache__' || entry.name === '.git') continue
          const child = `${rel}/${entry.name}`
          if (entry.isDirectory()) walk(child)
          else files.push(child)
        }
      }
      walk('hooks')
      walk('optional-plugins')

      const hookFiles = files.filter((f) => f.startsWith('hooks/'))
      expect(hookFiles.length, 'hooks/ yielded no files; the scan would pass vacuously').toBeGreaterThan(0)

      const hits: string[] = []
      for (const rel of files) {
        const abs = path.join(ROOT, rel)
        if (!fs.existsSync(abs)) continue
        const raw = fs.readFileSync(abs)
        // A binary file has no scope field to find; skipping it is not a pass.
        if (raw.includes(0)) continue
        raw.toString('utf8').split(/\r?\n/).forEach((line, i) => {
          for (const s of SCOPE_STRINGS) if (line.includes(s)) hits.push(`${repoRelative(ROOT, abs)}:${i + 1}: ${s}`)
        })
      }
      expect(hits, 'a producer or writer reads a scope field; capture must not depend on scope').toEqual([])
    })
  })

  sqlite.describe('T007: the same item is stored the same way in every scope relation', () => {
    const T0 = Date.UTC(2026, 11, 3, 9, 0, 0)
    // Equal length, so sizes and truncation points are identical between cases.
    const IN_SCOPE = 'aa.scope-case.test'
    const EXCLUDED = 'bb.scope-case.test'
    const OUTSIDE = 'cc.scope-case.test'
    /** Moved out of the row by the body store (INLINE_THRESHOLD = 4096 in
     *  src/core/http-body-store.ts). Deliberately carries no hostname, so its
     *  content hash is the same in every relation. */
    const BIG_OUTPUT = `${'line of output that is not about any host\n'.repeat(200)}end of output\n`
    const SLOW = 120_000

    type Relation = 'in-scope' | 'excluded' | 'not-in-allow-list' | 'no-scope'
    const RELATIONS: Relation[] = ['in-scope', 'excluded', 'not-in-allow-list', 'no-scope']
    const hostOf = (r: Relation): string => (r === 'in-scope' ? IN_SCOPE : r === 'excluded' ? EXCLUDED : OUTSIDE)

    /** The items a door delivers. `host` is the only thing that changes. */
    const shellItem = (host: string): Item => ({
      agent_type: 'shell',
      target_id: host,
      data: {
        subtype: 'command_end',
        command: `curl https://${host}/probe`,
        detectedTarget: host,
        terminalId: 't1',
        command_id: 'c1',
        exit_code: 0,
        stdout: BIG_OUTPUT,
        stdout_truncated: true
      }
    })
    const httpItem = (host: string): Item => ({
      agent_type: 'scanner',
      target_id: host,
      data: { subtype: 'http_request_start', flow_id: 'f1', method: 'GET', url: `https://${host}/p`, host }
    })
    const markerItem = (host: string): Item => ({
      agent_type: 'marker',
      target_id: host,
      data: { title: 'probe', notes: '' }
    })

    type Door = 'api' | 'spool' | 'in-process'
    const DOORS: Door[] = ['api', 'spool', 'in-process']
    const itemsFor = (door: Door, host: string): Item[] =>
      door === 'in-process' ? [markerItem(host), shellItem(host)] : [shellItem(host), httpItem(host)]

    const dirs: string[] = []
    const tmp = (label: string): string => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-${label}`))
      dirs.push(d)
      return d
    }

    /** The project's own configuration, written the way the app stores it. */
    const writeScope = (dir: string, relation: Relation): void => {
      const scope = relation === 'no-scope'
        ? ['scope:', '  targets: []', '  excludeTargets: []']
        : ['scope:', '  targets:', `    - ${IN_SCOPE}`, '  excludeTargets:', `    - ${EXCLUDED}`]
      fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-equiv', ...scope].join('\n'))
    }

    beforeEach(() => {
      interceptHttp()
      vi.useFakeTimers({ toFake: ['Date'], now: T0 })
    })
    afterEach(() => {
      vi.useRealTimers()
      for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
    })

    /** Columns that cannot be the same for two rows at all. */
    const NOT_COMPARABLE = ['id', 'hash', 'prev_hash', 'signature', 'monotonic_ns', 'created_at', 'timestamp', 'session_id', 'data']

    /** A stored row in a form two deliveries can be compared in: the host
     *  replaced by a placeholder, the receiver's per-row id replaced by one. */
    function comparable(r: StoredRow, host: string): { table: string; columns: Record<string, unknown>; data: string } {
      const data = JSON.parse(JSON.stringify(r.data)) as Record<string, unknown>
      const stamp = data._ingest as Record<string, unknown> | undefined
      if (stamp) stamp.event_id = '<event_id>'
      const columns: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(r.row)) {
        if (NOT_COMPARABLE.includes(k)) continue
        columns[k] = typeof v === 'string' ? v.split(host).join('<host>') : v
      }
      return { table: r.table, columns, data: JSON.stringify(data).split(host).join('<host>') }
    }

    const kindOf = (r: StoredRow): string => `${r.table}:${String(r.row.agent_type)}.${String(r.data.subtype ?? '')}`

    async function sendThrough(door: Door, relation: Relation): Promise<StoredRow[]> {
      const dir = tmp(`scope-${door}-${relation}-`)
      writeScope(dir, relation)
      const rt = await openRuntime(dir)
      try {
        const items = itemsFor(door, hostOf(relation))
        if (door === 'in-process') for (const item of items) rt.inProcess(item)
        else if (door === 'api') for (const item of items) await rt.api(item)
        else rt.spool(items, tmp(`scope-spool-${door}-${relation}-`))
      } finally {
        await rt.close()
      }
      return storedRows(dir)
    }

    it('the four relations are four different classifications', () => {
      // Without this the matrix could collapse into one relation and still pass.
      const scoped = tmp('scope-precondition-')
      writeScope(scoped, 'in-scope')
      const policy = snapshotScope(loadConfig(scoped))
      expect(policy.targets).toEqual([IN_SCOPE])
      expect(policy.excludeTargets).toEqual([EXCLUDED])
      const bare = tmp('scope-precondition-bare-')
      writeScope(bare, 'no-scope')
      const noScope = snapshotScope(loadConfig(bare))
      expect(noScope.targets).toEqual([])
      expect(noScope.excludeTargets).toEqual([])

      const statuses = [
        classifyScope(IN_SCOPE, policy).status,
        classifyScope(EXCLUDED, policy).status,
        classifyScope(OUTSIDE, policy).status,
        classifyScope(OUTSIDE, noScope).status
      ]
      expect(statuses).toEqual(['in-scope', 'excluded', 'out-of-scope', 'no-scope'])
      expect(new Set(statuses).size).toBe(4)
    })

    it.each(DOORS)('%s: every item is stored once, identically, in all four relations, output included', async (door) => {
      const byRelation = new Map<Relation, StoredRow[]>()
      for (const relation of RELATIONS) byRelation.set(relation, await sendThrough(door, relation))

      const kinds = [...new Set(itemsFor(door, hostOf('in-scope')).map((item) => `${item.agent_type}.${String(item.data.subtype ?? '')}`))]
      expect(kinds.length).toBeGreaterThan(0)

      for (const kind of kinds) {
        const ofKind = (rows: StoredRow[]): StoredRow[] => rows.filter((r) => kindOf(r).endsWith(`:${kind}`))
        const counts = RELATIONS.map((relation) => ofKind(byRelation.get(relation)!).length)
        expect(counts, `${door} ${kind}: one row in every relation`).toEqual([1, 1, 1, 1])

        const reference = comparable(ofKind(byRelation.get('in-scope')!)[0], hostOf('in-scope'))
        for (const relation of RELATIONS.slice(1)) {
          const other = comparable(ofKind(byRelation.get(relation)!)[0], hostOf(relation))
          expect(other, `${door} ${kind} differs in relation ${relation}`).toEqual(reference)
        }
      }

      // The large output, read from the rows already in hand: the shell row is
      // one of them, so this needs no second pass through the doors.
      const references: unknown[] = []
      for (const relation of RELATIONS) {
        const shell = byRelation.get(relation)!.find((r) => kindOf(r).startsWith('events:shell.command_end'))
        expect(shell, `${door} ${relation}: the shell row is missing`).toBeTruthy()
        const data = shell!.data as Record<string, unknown>
        // Moved out of the row: the text is gone, a content reference is there.
        expect(data.stdout, `${door} ${relation}: the output was kept in the row`).toBeUndefined()
        expect(data.stdout_truncated, `${door} ${relation}: the truncation marker moved`).toBe(true)
        const ref = data.stdout_ref as { sha256?: string; size?: number; truncated?: boolean } | undefined
        expect(ref?.sha256, `${door} ${relation}: no out-of-row reference`).toMatch(/^[a-f0-9]{64}$/)
        references.push({ sha256: ref!.sha256, size: ref!.size, truncated: ref!.truncated })
      }
      expect(new Set(references.map((r) => JSON.stringify(r))).size, 'the out-of-row reference differs by scope relation').toBe(1)
    }, SLOW)
  })
})
