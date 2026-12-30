// C3.2(a): hostile bundles for the import, made at test time from a real
// export. Nothing hostile is committed: each case is a copy of a bundle the
// app wrote, changed in one way. Keys are made at run time into a temporary
// directory; nothing here is a real credential.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDB, closeDB, bindDBEngagement } from '../../src/core/db/index'
import * as events from '../../src/core/db/events'
import * as ops from '../../src/core/db/operators'
import { closeHttpBodyIndex } from '../../src/core/http-body-index'
import { buildExportPlan } from '../../src/core/export-planning'
import { exportBundle } from '../../src/core/bundle-export'
import { DELIVERED_TARGET } from './delivered-fixtures'

const ENG = 'eng-import'

/** A project exported as a real v5 bundle: a withheld row (a stub), a masked
 *  bearer value (a redaction row), the seal, a logged-tier DNS row, and two values accepted on
 *  purpose and flagged (an integer beyond 2^53, a lone surrogate). Closes the
 *  project's database before it returns. */
/** B2d-1: `unsigned`, no operator is made, so no key signs a row;
 *  `noSecret`, the row with a bearer token (which the export redacts) is left
 *  out, so no row is redacted; `plant`, one more row with a bearer token,
 *  written as if by that operator id (a source planting a row). */
/*  `loot`: a row whose output holds `api_key=<loot>`, a loot row naming it as
 *  its cause, and a second row holding the bare value, as an older or other
 *  writer leaves them (the caller turns the export's mask off).
 *  `plantLogged`: one more logged-tier row, written as if by that operator id.
 *  `loggedBody`: an HTTP response (a logged-tier row) whose body is that text,
 *  stored as an attachment no chained row references.
 *  `chainedBodies` (B2d-3): chained rows whose content is in the body store:
 *  two command rows whose output is the one text body `text` (a `stdout_ref`
 *  each), a browser response whose body is `text` too (`response_body_ref`),
 *  a command row holding its own text beside a `stdout_ref` to `text`, a
 *  command row whose raw terminal output (`output_body_ref`, bytes) is `text`
 *  in colour codes, and, when `binary` is given, a browser response whose body is those bytes
 *  (stored as bytes, `encoding: base64`). */
export function exportRealBundle(root: string, opts: { unsigned?: boolean; noSecret?: boolean; plant?: string; plantLogged?: string; loggedBody?: string; loot?: string;
  chainedBodies?: { text: string; binary?: Buffer } } = {}): { bundle: string; project: string; markerId: string } {
  const project = path.join(root, 'project')
  fs.mkdirSync(project, { recursive: true })
  fs.writeFileSync(path.join(project, 'config.yaml'), ['engagement:', `  id: ${ENG}`, 'scope:', '  targets:', `    - ${DELIVERED_TARGET}`].join('\n'))
  initDB(project); bindDBEngagement(ENG)
  if (!opts.unsigned) ops.createOperator({ id: 'op-imp', name: 'op-imp', token: ops.generateToken(), isPrimary: true })
  const ins = (type: string, data: Record<string, unknown>, targetId = DELIVERED_TARGET) =>
    events.insertEvent(type, { _ingest: { target_via: 'explicit' }, ...data }, { operatorId: 'op-imp', targetId })!
  ins('shell', { subtype: 'command_start', command: 'nmap -sV 192.0.2.10', command_id: 'c1', cwd: '/home/op' })
  ins('shell', { subtype: 'command_end', command: 'nmap -sV 192.0.2.10', command_id: 'c1', exit_code: 0, stdout: '22/tcp open ssh\n' })
  const bearer = ['imp-bear', 'er-0123456789abcdef'].join('')
  if (!opts.noSecret) ins('shell', { subtype: 'command_end', command: `curl -H '${['Author', 'ization'].join('')}: Bearer ${bearer}' https://${DELIVERED_TARGET}/`, command_id: 'c2', exit_code: 0, stdout: '{}' })
  if (opts.loot) {
    const found = ins('shell', { subtype: 'command_end', command: 'cat .env', command_id: 'c4', exit_code: 0, stdout: `api_key=${opts.loot}\n` }) as { id: string }
    ins('loot', { subtype: 'loot_detected', type: 'generic_api_key', _causes: [found.id] })
    ins('shell', { subtype: 'command_end', command: 'grep -r key .', command_id: 'c5', exit_code: 0, stdout: `config.yml: ${opts.loot}\n` })
  }
  if (opts.plant) {
    events.insertEvent('shell', { _ingest: { target_via: 'explicit' }, subtype: 'command_end', command: `curl -H '${['Author', 'ization'].join('')}: Bearer ${bearer}x' https://${DELIVERED_TARGET}/`, command_id: 'c3', exit_code: 0, stdout: 'planted' },
      { operatorId: opts.plant, targetId: DELIVERED_TARGET })
  }
  // Out of scope: withheld, so the bundle carries a stub.
  ins('shell', { subtype: 'command_end', command: 'ping -c1 198.51.100.7', exit_code: 0, stdout: '1 packet' }, '198.51.100.7')
  // B1: kept as the writer wrote them, and flagged.
  ins('marker', { subtype: 'marker', title: 'odd values', big: 2 ** 60 + 1, text: 'half \ud800 pair' })
  // The logged tier: a DNS lookup, so events_logged.jsonl has a row.
  ins('dns', { subtype: 'dns_query', qname: DELIVERED_TARGET, qtype: 'A' })
  if (opts.loggedBody) {
    const sha = crypto.createHash('sha256').update(opts.loggedBody).digest('hex')
    fs.mkdirSync(path.join(project, 'http-bodies'), { recursive: true })
    fs.writeFileSync(path.join(project, 'http-bodies', `${sha}.body`), opts.loggedBody)
    ins('scanner', { subtype: 'http_response', flow_id: 'f1', response_body_ref: { sha256: sha, file: `${sha}.body`, size: opts.loggedBody.length, encoding: 'text' } })
  }
  if (opts.chainedBodies) {
    const store = (bytes: Buffer, encoding: 'text' | 'base64') => {
      const sha = crypto.createHash('sha256').update(bytes).digest('hex')
      fs.mkdirSync(path.join(project, 'http-bodies'), { recursive: true })
      fs.writeFileSync(path.join(project, 'http-bodies', `${sha}.body`), bytes)
      return { sha256: sha, file: `${sha}.body`, size: bytes.length, encoding }
    }
    const text = store(Buffer.from(opts.chainedBodies.text, 'utf8'), 'text')
    ins('shell', { subtype: 'command_end', command: 'cat notes.txt', command_id: 'b1', exit_code: 0, stdout_ref: text })
    ins('shell', { subtype: 'command_end', command: 'cat notes.txt again', command_id: 'b2', exit_code: 0, stdout_ref: text })
    ins('browser', { subtype: 'network_response', url: `https://${DELIVERED_TARGET}/notes`, status: 200, response_body_ref: text })
    // A row holding text of its own beside a ref to the saved body (older rows hold both).
    ins('shell', { subtype: 'command_end', command: 'cat notes.txt inline', command_id: 'b3', exit_code: 0, stdout: 'see the saved copy\n', stdout_ref: text })
    // Terminal output kept raw, as bytes: the body text with colour codes around it.
    ins('shell', { subtype: 'command_end', command: 'cat notes.txt raw', command_id: 'b4', exit_code: 0,
      output_body_ref: store(Buffer.from(`\u001b[1m${opts.chainedBodies.text}\u001b[0m`, 'utf8'), 'base64') })
    if (opts.chainedBodies.binary) {
      ins('browser', { subtype: 'network_response', url: `https://${DELIVERED_TARGET}/logo.png`, status: 200, response_body_ref: store(opts.chainedBodies.binary, 'base64') })
    }
  }
  if (opts.plantLogged) {
    events.insertEvent('dns', { _ingest: { target_via: 'explicit' }, subtype: 'dns_query', qname: `planted.${DELIVERED_TARGET}`, qtype: 'A' },
      { operatorId: opts.plantLogged, targetId: DELIVERED_TARGET })
  }
  // B1, kind: a chain row claiming to be the seal is a row.
  const marker = ins('marker', { subtype: 'seal', title: 'claims to be the seal' })
  const meta = { id: ENG, name: 'import', path: project, createdAt: 1, lastOpened: 1 }
  const plan = buildExportPlan(meta as never, { format: 'bundle' })
  const bundle = exportBundle(ENG, {
    scope: plan.scopeSnapshot, snapshot: plan.snapshot, includeEventIds: new Set(plan.selectedEventIds),
    exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
    delivery: { summary: plan.delivery, chainHead: plan.chainHead }, attachments: plan.attachments,
    outRoot: path.join(root, 'exports')
  }).outDir
  closeHttpBodyIndex()
  closeDB()
  return { bundle, project, markerId: (marker as { id: string }).id }
}

const made: string[] = []

/** A new temporary folder, removed by removeCorpusFolders. */
export function corpusFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-corpus-'))
  made.push(dir)
  return dir
}

/** Remove every folder copyBundle and corpusFolder made. Call it in afterEach. */
export function removeCorpusFolders(): void {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
}

/** A fresh copy of `bundle` to change, under a folder removeCorpusFolders removes. */
export function copyBundle(bundle: string): string {
  const out = path.join(corpusFolder(), 'bundle')
  fs.cpSync(bundle, out, { recursive: true })
  return out
}

/** Change the manifest and write its checksum again, so that what refuses
 *  the copy is the rule under test, not the checksum. */
export function editManifest(dir: string, change: (m: Record<string, unknown>) => void): void {
  const file = path.join(dir, 'manifest.json')
  const m = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  change(m)
  const text = JSON.stringify(m, null, 2)
  fs.writeFileSync(file, text)
  fs.writeFileSync(path.join(dir, 'manifest.sha256'), crypto.createHash("sha256").update(text).digest("hex") + "\n")
}

/** Replace line `n` (1-based) of an events file with `text`, or insert a copy
 *  of it after itself when `duplicate` is set. */
export function editLine(dir: string, file: string, n: number, change: { text?: string; duplicate?: boolean }): string {
  const abs = path.join(dir, file)
  const lines = fs.readFileSync(abs, 'utf8').split('\n')
  const old = lines[n - 1]
  if (change.duplicate) lines.splice(n, 0, old)
  else lines[n - 1] = change.text ?? old
  fs.writeFileSync(abs, lines.join('\n'))
  return old
}
