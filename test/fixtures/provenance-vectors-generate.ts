// Generator for test/fixtures/provenance-vectors/ — new rows, stamped by the
// receiver (`data._ingest`, Spec 071 FR-005), exported as one sealed bundle,
// with what both verifiers say about it (T031).
//
// The other half of test/fixtures/golden-pre071: that fixture is rows written
// before the stamp, held so they never change; this one is rows written with
// it, held so a change to what the stamp writes is seen, and so both verifiers
// are shown accepting it. FR-020 keeps the hash formula; `_ingest` is inside
// `data`, so the vectors are the proof that the app's verifier and
// tools/redlog-verify.py serialise it alike (FR-006).
//
// Run through the test, never by hand:
//
//   REDLOG_WRITE_PROVENANCE_VECTORS=1 npx vitest run test/provenance-vectors.test.ts
//
// rewrites the fixture (both bundles); without the variable the test regenerates into a
// temporary directory and fails if the rows differ from what is committed.
// Regenerate only in a commit that changes what new rows carry, and say so.
//
// Deterministic the same way golden-pre071-generate.ts is: faked wall clock
// with the monotonic clock following it, counted ids, fixed host name, and the
// operator's Ed25519 key derived from a public seed at run time.
//
// The doors, each with the stamp it must carry:
//   in-process      session_start written straight through insertEvent, as
//                   main does on every open (FR-022); ingestEvent; the
//                   export's own rows (logged digest, seal)
//   derived         a companion (a pivot) the pipeline derives from a command,
//                   and the loot row and scope_violation it derives without one
//   legacy-api      ingest() with the entrance POST /api/events passes, chained
//                   and logged; with a forged stamp and receiver-owned keys in
//                   the data (`stripped`); beside the receiver's own `_raw`,
//                   `_source_time_rejected` and `_clock_anomaly`
//   legacy-handoff  a hook spool file replayed by main's drain
//
// And a second bundle, exported while the NTP offset is past the clock-anomaly
// threshold: its seal row carries `_clock_anomaly` (both verifiers' seal key
// check once refused that, making every export with a bad clock unverifiable).

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

// Assembled at run time. Written out as `password=<value>`, a fixture like
// this is reported by the repository's secret scanner as a real credential.
const fakeCredential = (...parts: string[]): string => ['pass', 'word', '='].join('') + parts.join('')
import {
  appVerifyView, clockControl, digestRows, dumpRows, packDir, runPythonVerifier, sha256, unpackTo, writeOperatorKeys, type GoldenExpected
} from './golden-pre071-generate'

export const ENG = 'eng-provenance-vectors'
export const OP = 'op-provenance'
export const T_START = Date.UTC(2026, 10, 13, 10, 0, 0)
const HOST = 'provenance-vectors-host'

export const BUNDLE = 'bundle.json.gz'
/** A second export, taken while the NTP offset is past the clock-anomaly
 *  threshold, so its seal row carries `_clock_anomaly` beside `_ingest`. */
export const CLOCK_BUNDLE = 'bundle-clock-anomaly.json.gz'
const OUTPUTS = [BUNDLE, CLOCK_BUNDLE, 'expected.json'] as const

export interface ProvenanceExpected {
  generatedFrom: string
  rows: GoldenExpected['rows']
  rowsSha256: string
  /** Each row's stamp without its event_id, in rowid order per tier. */
  stamps: Record<string, Array<{ id: string; subtype: string | null; stamp: Record<string, unknown> }>>
  appVerify: Record<string, unknown>
  bundleVerify: Record<string, unknown>
  pythonVerify: { status: number | null; stdout: string; stderr: string }
  /** What both verifiers say about CLOCK_BUNDLE. */
  clockAnomaly: { bundleVerify: Record<string, unknown>; pythonVerify: { status: number | null; stdout: string; stderr: string } }
  /** sha256 of the tools/redlog-verify.py both bundles embed. The seal's
   *  manifestSha256 covers its checksum, so the record holds only while the
   *  verifier is byte for byte this one. */
  verifierSha256: string
}

/** Faking the clock module for the generator; the monotonic counter follows
 *  the faked wall clock from this fixture's start. */
export function clockMockVectors(real: Record<string, unknown>): Record<string, unknown> {
  return {
    ...real,
    monotonicNs: () => String(BigInt(Date.now() - T_START) * 1_000_000n + 5_000_000_000n),
    getNtpOffsetMs: () => clockControl.ntpOffsetMs
  }
}

export function stampsOf(rows: Record<string, Array<Record<string, unknown>>>): ProvenanceExpected['stamps'] {
  const out: ProvenanceExpected['stamps'] = {}
  for (const table of ['events', 'events_logged']) {
    out[table] = (rows[table] ?? []).map((r) => {
      const { event_id: _id, ...stamp } = (JSON.parse(String(r.data)) as { _ingest?: Record<string, unknown> })._ingest ?? {}
      return { id: String(r.id), subtype: (r.subtype as string | null) ?? null, stamp }
    })
  }
  return out
}

/**
 * Write the vectors into `out`: bundle.json.gz (packed; see packDir) and
 * expected.json. Only those two are replaced.
 *
 * Call with `vi.doMock(<clock module>, clockMockVectors)` in place and modules
 * reset; the other fakes are installed and removed here.
 */
export async function generateProvenanceVectors(out: string): Promise<ProvenanceExpected> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-provenance-vectors-'))
  const projectDir = path.join(work, 'project')
  const spoolDir = path.join(work, 'spool')
  const keysDir = path.join(work, 'keys')
  const prevKeys = process.env.REDLOG_KEYS_DIR
  process.env.REDLOG_KEYS_DIR = keysDir
  let id = 0
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}` as `${string}-${string}-${string}-${string}-${string}`)
  vi.spyOn(os, 'hostname').mockReturnValue(HOST)
  vi.useFakeTimers({ now: T_START, toFake: ['Date'] })
  clockControl.ntpOffsetMs = null
  try {
    const db = await import('../../src/core/db/index')
    const events = await import('../../src/core/db/events')
    const ops = await import('../../src/core/db/operators')
    const ingestMod = await import('../../src/core/ingest')
    const { LEGACY_API } = await import('../../src/core/ingest/stamp')
    const { exportBundle } = await import('../../src/core/bundle-export')
    const { verifyBundleDir } = await import('../../src/core/bundle-verify')
    const { verifyChainFullAsync } = await import('../../src/core/chain-anchor')
    const { closeHttpBodyIndex } = await import('../../src/core/http-body-index')
    const { drainSpoolAsMain } = await import('../helpers/spool-drain-as-main')

    const step = (): void => { vi.advanceTimersByTime(1000) }
    db.initDB(projectDir)
    db.bindDBEngagement(ENG)
    ingestMod._resetIngest()
    writeOperatorKeys(keysDir, OP)
    ops.createOperator({ id: OP, name: 'Provenance Operator', token: ['provenance', 'vectors', 'operator'].join('-'), isPrimary: true })
    const who = { engagementId: ENG, operatorId: OP }
    const api = (agentType: string, data: Record<string, unknown>, extra: { raw?: string } = {}): void => {
      step()
      const r = ingestMod.ingest({ agentType, data, ...who, entrance: LEGACY_API, envelope: extra })
      if (!r.event) throw new Error(`vectors: ${agentType}.${String(data.subtype)} was not written (${r.skipped})`)
    }

    // in-process, straight through insertEvent: what main writes on every open.
    step()
    events.insertEvent('system', { subtype: 'session_start' }, who)

    // legacy-api: chained, logged, forged, raw, rejected source time.
    api('shell', { subtype: 'command_start', command: 'nmap -sV 10.0.0.5', terminalId: 't-api', pid: 4001, command_id: 'c-1', source_timestamp: Date.now() })
    api('scanner', { subtype: 'http_request_start', flow_id: 'f-1', method: 'GET', url: 'http://10.0.0.5/' })
    api('shell', { subtype: 'command_start', command: 'id', terminalId: 't-api', pid: 4002,
      _ingest: { v: 1, door: 'in-process', producer: 'builtin-terminal', auth: 'in-process', credential: null },
      _raw: { sha256: '0'.repeat(64), size: 0 }, _clock_anomaly: { reason: 'forged' }, _source_time_rejected: { value: 0, reason: 'forged' } })
    api('shell', { subtype: 'command_start', command: 'uname -a', terminalId: 't-api', pid: 4003 },
      { raw: JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command: 'uname -a' } }) })
    api('shell', { subtype: 'command_start', command: 'date', terminalId: 't-api', pid: 4004, source_timestamp: 1_763_000_000 })

    // in-process, with the receiver's clock anomaly; derived, a pivot.
    step()
    clockControl.ntpOffsetMs = 45_000
    ingestMod.ingestEvent('shell', { subtype: 'command_start', command: 'whoami', terminalId: 'term-1', pid: 4005, source: 'builtin-terminal' }, who)
    clockControl.ntpOffsetMs = null
    // derived, without emitCompanion: the loot row a command's output yields
    // and the scope_violation its target causes (review B).
    const { LootDetector } = await import('../../src/core/loot-detector')
    const { ChainEmitter } = await import('../../src/core/alert/surface')
    const loot = new LootDetector()
    loot.configure({ identity: { projectId: 'p-vectors', engagementId: ENG, operatorId: OP } })
    const emitter = new ChainEmitter(who)
    ingestMod.configureIngest({ lootDetector: loot, alertRuntime: { dispatchTargetHit: (input) => emitter.handle({
      kind: 'scope', signal: { target: input.target, action: input.action, source: input.source, sourceEventId: input.sourceEventId },
      distance: 'out-of-scope', authority: 'fact', severity: 'warning'
    } as never) } })
    step()
    ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_start', command: 'curl -s https://203.0.113.7/creds', terminalId: 'term-1', pid: 4008 }, ...who })
    step()
    ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_end', command: 'curl -s https://203.0.113.7/creds', terminalId: 'term-1', pid: 4008,
      exit_code: 0, stdout: fakeCredential('Vect0r', 'S3cret', 'Value!') + '\n' }, ...who })
    ingestMod.configureIngest({ lootDetector: null, alertRuntime: null })
    step()
    const pivotCommand = 'sshuttle -r user@jump 10.10.0.0/16'
    const pivot = ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_start', command: pivotCommand, terminalId: 'term-1', pid: 4006 }, ...who })
    // Decision 2026-12-25 §1 (#176): ingest no longer derives a pivot row. The
    // vectors keep the one an earlier version derived here, written as its
    // emitCompanion wrote it, so they still pin a `derived` row, now of a
    // legacy kind, and the bundle bytes say old rows export and verify as before.
    const { detectPivot } = await import('../../src/core/pivot-detector')
    const p = detectPivot(pivotCommand)
    if (!pivot.event || !p) throw new Error('vectors: no pivot command row')
    const legacyPivot = ingestMod.ingest({
      agentType: 'pivot', data: {
        subtype: p.subtype, tool: p.tool, via: p.via, route: p.route,
        socks_port: p.socksPort, forward: p.forward, mitre_ttp: p.mitreTtp,
        command: pivotCommand,
        description: `Pivot via ${p.tool}${p.via ? ` → ${p.via}` : ''}${p.route ? ` (${p.route})` : ''}`,
        _causes: [pivot.event.id]
      }, ...who, targetId: p.via || pivot.event.targetId || undefined, targetVia: p.via ? 'explicit' : undefined, derived: true
    })
    if (!legacyPivot.event) throw new Error('vectors: no legacy pivot row')

    // legacy-handoff: a hook spool file.
    fs.mkdirSync(spoolDir)
    fs.writeFileSync(path.join(spoolDir, '0001.json'), JSON.stringify({
      agent_type: 'shell', data: { subtype: 'command_start', command: 'ls /tmp', shell: 'bash', pid: 4007, terminalId: 't-spool', source_timestamp: Date.now() - 30_000 },
      _identity: who
    }))
    step()
    const drained = drainSpoolAsMain(spoolDir, who)
    if (!drained || drained.replayed !== 1) throw new Error(`vectors: spool replay ${JSON.stringify(drained)}`)

    // A row `deliver` cannot place by a target is asked about, and an export
    // leaves it out (FR-112). The operator answers for every row written above:
    // one chained delivery mark delivering them as recorded, so the bundle carries
    // the rows these vectors are about.
    const { writeDeliveryMark } = await import('../../src/core/delivery/marks')
    const answered = ['events', 'events_logged'].flatMap((t) => (db.getDB().prepare(`SELECT id FROM ${t}`).all() as Array<{ id: string }>).map((r) => r.id))
    step()
    writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: answered } }, who)
    step()
    const bundle = exportBundle(ENG, { outRoot: path.join(work, 'export'), bundleVersion: 4 }) // pinned v4 vectors

    // The clock is off by more than the threshold while exporting: the seal
    // row (and the logged digest row) are stamped with `_clock_anomaly`.
    step()
    clockControl.ntpOffsetMs = 45_000
    const clockBundle = exportBundle(ENG, { outRoot: path.join(work, 'export-clock'), bundleVersion: 4 })
    clockControl.ntpOffsetMs = null

    const appVerify = appVerifyView(await verifyChainFullAsync() as unknown as Record<string, unknown>)
    const rows = dumpRows(db.getDB())
    closeHttpBodyIndex()
    db.closeDB()

    fs.mkdirSync(out, { recursive: true })
    for (const o of OUTPUTS) fs.rmSync(path.join(out, o), { recursive: true, force: true })
    fs.writeFileSync(path.join(out, BUNDLE), packDir(bundle.outDir))
    fs.writeFileSync(path.join(out, CLOCK_BUNDLE), packDir(clockBundle.outDir))
    // What the verifiers say is taken from the packed bytes, unpacked, as the
    // test will see them.
    const seen = unpackTo(path.join(out, BUNDLE), path.join(work, 'unpacked', 'bundle'))
    const seenClock = unpackTo(path.join(out, CLOCK_BUNDLE), path.join(work, 'unpacked', 'bundle-clock'))
    const { events: chained, events_logged: logged } = rows
    const verifierSha256 = sha256(fs.readFileSync(path.join(seen, 'redlog-verify.py')))
    if (sha256(fs.readFileSync(path.join(seenClock, 'redlog-verify.py'))) !== verifierSha256) throw new Error('vectors: the two bundles embed different verifiers')
    const expected: ProvenanceExpected = {
      generatedFrom: 'test/fixtures/provenance-vectors-generate.ts (Spec 071 T031)',
      ...digestRows({ events: chained, events_logged: logged }),
      stamps: stampsOf(rows),
      appVerify,
      bundleVerify: verifyBundleDir(seen) as unknown as Record<string, unknown>,
      pythonVerify: runPythonVerifier(seen),
      clockAnomaly: { bundleVerify: verifyBundleDir(seenClock) as unknown as Record<string, unknown>, pythonVerify: runPythonVerifier(seenClock) },
      verifierSha256
    }
    fs.writeFileSync(path.join(out, 'expected.json'), JSON.stringify(expected, null, 2) + '\n')
    return expected
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
    fs.rmSync(work, { recursive: true, force: true })
  }
}
