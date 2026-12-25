// Spec 072 T005 (plan D3) — two ratchets that only go down, and a third for
// the tables themselves.
//
// The registry exists because the same question — "what is this kind?" — is
// answered by comparing strings in dozens of places. Each comparison is a place
// a new kind has to be remembered. This counts them with the TypeScript parser
// (not a grep: a word in a comment or a template is not a comparison) over
// src/**/*.{ts,tsx}, excluding src/core/kinds/** where the registry will live.
//
//   AGENT   — a comparison of an `agentType` / `agent_type` access with a string
//             literal (===, !==, ==, !=, either side), a `case 'x':` of a
//             `switch` on one, and `agent_type = 'x'` / `!=` / `IN (` inside an
//             SQL string.
//   SUBTYPE — the same for `subtype` (`data.subtype === 'x'`, a `case` of
//             `switch (d.subtype)`, `subtype = 'x'` / `IN (` in SQL).
//
// TABLES — the 31 kind-keyed tables of plan.md 「表的清點」, each recognised by
// the declaration that IS the table, so a rename or a fold is noticed. Folding
// one (Phases 3-6) means deleting its declaration and adding its id to FOLDED.
// TABLE_BASELINE stays 31: the assertion is `live === TABLE_BASELINE -
// FOLDED.length`, so lowering it as well would count the fold twice.
//
// Lowering AGENT_BASELINE / SUBTYPE_BASELINE: delete a comparison (ask the
// registry instead), run this file once with the baseline at 0 to read the new
// total, set it. Raising one needs a reason in the PR. A comparison that is
// right to keep goes in kind-literal-allowlist.json with a reason instead; an
// entry that matches nothing fails.
//
// Blind spots, as in test/mutation-guard.test.ts: a literal held in a variable
// (`const k = 'shell'; agentType === k`), a lookup through an object
// (`LABEL[agentType]`), `.includes(agentType)` on an array, and any comparison
// written in a non-TypeScript file are not seen. The count is of the
// comparisons the parser can name, not of everything that depends on a kind.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import glob from 'fast-glob'
import { repoRelative } from '../helpers/repo-path'

const ROOT = path.join(__dirname, '..', '..')

// Counted 2026-11-13 on origin/main c27ed558: 276 agent_type comparisons in 68 files, 303 subtype
// comparisons in 68 files. The spec's figure (about 274 in
// 62 files) was counted by a looser pattern on 2026-11-12; this is the parser's.
// 2026-11-15, three changes:
// - activityKey's `'scanner'` became the HTTP_AGENT constant that search's
//   exchange unit binds (activity-projection.ts httpExchangeSql): agent -1.
// - ATTACHED_CAUSE_SQL (activity-projection.ts), the SQL twin of
//   attachedCauseId: agent +1, subtype +1. The projection has to ask it in SQL —
//   a UDF would add a JavaScript call per projected row — and there is no
//   registry yet to ask instead. The JavaScript side reuses the classification's
//   existing comparison and adds none.
// - Spec 071 SC-003, a command's links surviving a restart: agent +5, subtype
//   +5. db/stored-links.ts reads a command's start, end, final chunk and chunk
//   numbers, and a flow's request and response, back from the rows, and
//   db/index.ts's two partial indexes repeat the probes' kinds; the late-output
//   bookkeeping in ingest.ts was folded from two maps into one and gave back
//   most of what its JavaScript side added. The probes must name the kinds for
//   SQLite to use the partial indexes, and there is no registry yet to ask.
// 2026-11-15, Spec 071 T035: receiverProvenance (evidence-rules.ts) finds a
//   session's start by `agentType !== 'system'` and `subtype !==
//   'session_start'`: agent +1, subtype +1. It is a verifier rule, and
//   tools/redlog-verify.py states the same comparison in Python, where no
//   registry can reach; the rule's other comparisons in that file
//   (attachmentRefs) are of the same kind.
// 2026-11-15, Spec 071 `_ingest.target_via`: ingest no longer gives a file the
//   operator adds the global target, which was `agentType === 'file_transfer'
//   && data.subtype === 'artifact_added'` in ingest.ts: agent -1, subtype -1.
//   The in-app call sites that now pass the selected target compare no kind.
// 2026-11-18, ruling 7: main no longer screenshots when a command ends, which
//   was `event.agentType === 'shell' && d.subtype === 'command_end'` in
//   main/index.ts: agent -1, subtype -1.
// 2026-11-19: stream search and screenshot deletion add indexed SQL kind
// predicates. The stream search branch runs only for queries that can return shell rows.
// Raw Activity results now use the shared eventTitle.
// 2026-12-01: deleting lib/transcriptPicks.ts removed one agent_type and one subtype comparison: 276 -> 275, 310 -> 309.
// 2026-12-03, Spec 040 FR-006: withheldAttachments (export-attachments.ts) tells
//   a withheld screenshot row from a withheld command that carries a `filename`
//   by `agentType === 'screenshot'`: agent +1. Without it a marked command hid
//   the screenshot of that name. It is the comparison attachmentListingFold
//   (then listExportAttachments) makes in the same file; sharing one predicate would take the word out of
//   that function, where golden table #25 reads it, and there is no registry
//   yet to ask.
// 2026-12-04, Spec 077 T011: isMarkerOrSystem (delivery/selectors.ts) tells a
//   marker or a `system:*` row from the rest, because only an id selector may
//   cover one (077 Edge Cases): agent +2. Spec 072's `KindFamily` field — the
//   `signals` and `record` families — is what replaces them; until that
//   registry exists, these two comparisons are the rule, written once, and
//   selectors.test.ts names both kinds so the replacement has something to
//   check against.
// 2026-12-04, Spec 077 T011 second half: scopeState (delivery/state.ts) asks
//   `row.agentType === 'dns'` for FR-021's `dns` row — an out-of-scope `dns`
//   row is asked about, not withheld (R23): agent +1. 278 -> 279. Spec 072's
//   `KindFamily` replaces the comparison when the registry exists.
// 2026-12-04, Spec 077 T010: `system:delivery_mark` is asked about in two
// places. eventTitle.ts gives it a title (`d.subtype === 'delivery_mark'`), and
// delivery/selectors.ts `isDeliveryMark` is the one question the reader
// (marks.ts) and the state function (state.ts) both ask
// (`row.agentType === 'system' && row.data.subtype === 'delivery_mark'`).
// subtype +2, 309 -> 311; agent type +1, 279 -> 280.
// 2026-12-04, Spec 077 FR-022 item 3: a `session_output` or `session_end` row
//   takes the target its session's `session_start` row was stored with. Three
//   places name the kinds, and none of them can ask a registry that does not
//   exist yet: ingest.ts's rule (`agentType === 'shell'` and the two subtypes —
//   the agent check is not an optimisation, it is what stops an `agent` row
//   that happens to carry the same terminal id from reading a shell session's
//   target), db/stored-links.ts's probe, and the partial index in db/index.ts
//   that the probe has to name for SQLite to use it (stored-links.test.ts
//   asserts the plan). agent +3, 280 -> 283; subtype +4, 311 -> 315.
// 2026-12-05, Spec 077 T016 slice D5b: the API reads load the closure of the
//   rows they answer about, and delivery/load.ts (`loadClosureRequest`) reads an
//   operation's rows by the id that operation is keyed by. Each probe names its
//   kind so that SQLite uses the partial index built for it (db/index.ts): a
//   command's rows `agent_type = 'shell'` (idx_events_shell_command), a flow's
//   logged rows `agent_type = 'scanner'` with the two `subtype IN (...)` lists
//   (idx_events_logged_http_flow, idx_events_logged_stream_flows, repeated
//   verbatim as har-export-stream.ts does), and a tool call's rows
//   `agent_type = 'agent'` on the logged tier; the same word is read on the other
//   tier of a command and of a flow, because the closure must not assume which
//   tier an operation's rows sit in. The kinds are an access path and
//   closure.ts filters what comes back by operationKey, but there is no registry
//   yet to ask. agent +6, 282 -> 288; subtype +2, 315 -> 317.
// 2026-12-05, Spec 077 slice D7b: deleting db/do-not-export.ts removed its
//   comparisons (measured, not computed). agent -2, 288 -> 286; subtype -2, 317 -> 315.
// 2026-12-06, Spec 077 S45 (ruling 36): isAmendment (delivery/state.ts) tells a
//   mark's amendment from a mark by `data.subtype === 'amended'`, because an
//   amendment goes with the mark it amends and is not delivered as a marker in
//   its own right. marker-amend.ts writes that subtype and the renderer's fold
//   compares it; the delivery core may import neither, and there is no registry
//   yet to ask. The marker half asks selectors.ts's isMarkerRow and adds no
//   comparison. subtype +1, 315 -> 316.
// 2026-12-07, Spec 077 slice R2a (revision S52): delivery/loot-values.ts rebuilds
//   the text the write path scanned for loot, and the write path decides that by
//   kind (ingest.ts `enrich`): a shell row, not a command_start, and the two
//   chunked kinds session_output and command_output, each with its own tail. The
//   tail's bounded scan names `agent_type = 'shell'` in SQL. The comparisons
//   mirror the write path's one for one, and there is no registry yet to ask.
//   agent +2, 286 -> 288; subtype +3, 316 -> 319.
// Spec 077 FR-022 identifies stored shell session output for its delivery basis.
// #128: a copied Markdown snippet takes a shell row's command as typed, and
// finds the request and the response among the rows of one flow. Nothing in
// the renderer asks the registry yet. agent +1, 289 -> 290; subtype +2,
// counted below.
// 2026-12-25, Spec 077 FR-115: scope-version.ts reads the scope versions back
// from the `config_changed` rows in one SQL string, so SQLite can use the
// (agent_type, subtype) index; the registry has no field-level question to ask
// instead. agent +1, 290 -> 291; subtype +1, 334 -> 335.
// #176: the relay-node refresh asks kindTagOf instead of comparing the
// agent_type and the subtype, and the relay-node read no longer compares a
// pivot row's subtype. agent -1, 291 -> 290; subtype -1, counted below.
// #15: fetchToolCauseEvidence keeps the agent's own rows out of the evidence
// for its calls with `agent_type IN ('shell', 'scanner')` in its SQL, so the
// statement reads only RedLog's capture; the registry has no SQL to offer
// instead. agent +1, 290 -> 291.
// Spec 080: the AI transcripts an approved export offers are read from the
// chained `agent:transcript_snapshot` rows in SQL so SQLite uses the
// (agent_type, subtype) index; the writer reads the approval back as a
// `system` row and asks for an earlier seal of its export id in SQL. Whether a
// transcript may leave comes from deliver()'s withheld counts, not from the
// session's own rows (review of #271 H1). agent +3, 291 -> 294; subtype +1.
// #15: fetchToolTargets reads a tool call's input only from the agent's own
// rows (`e.agent_type = 'agent'`), so an id the renderer sends cannot make
// it read another kind's data; the registry has no SQL to offer instead.
// agent +1, 294 -> 295.
// C3.3a: the session Markdown export reads a delivered row by its kind to
// write it as a turn, a tool call or a command (session-markdown.ts kindOf).
// agent +2, 295 -> 297.
// #328: a built-in terminal replay read by time starts at the previous
// command_end of its recording (event-queries.ts
// queryPreviousBuiltinCommandEndAt), found by rowid range in SQL; the registry
// has no SQL to offer instead. agent +1, 297 -> 298.
const AGENT_BASELINE = 298
// Spec 077 FR-024 adds the title and always-delivered audit rule for system:delivery_rule.
// FR-021/022 compare session output and end, plus two recorded pivot subtypes.
// #4: the HAR export reads a stream's completion from the rows it exports,
// naming the chunk, the two message kinds and the four closes one for one
// with queryStreamSegments' SQL. subtype +7, 325 -> 332.
// #128 adds its two on top of that (see above): 332 -> 334.
// FR-115 adds one (see above): 334 -> 335; #176 removes one: 335 -> 334.
// #176, decision 2026-12-25 §1: ingest no longer reads a command_end for a
// pivot close. 334 -> 333.
// Spec 077 T061: delivery reads pivot setups with tunnelsInCommand, and
// pivot-detector.ts is deleted with its `socks_up` / `agent_connect`. 333 -> 331.
// Spec 080 adds one (see above): 331 -> 332.
// #328 adds one (see above): 332 -> 333.
const SUBTYPE_BASELINE = 333
const TABLE_BASELINE = 31

type Counter = 'agent' | 'subtype'
interface Hit { counter: Counter; file: string; line: number; text: string }

const OPS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken
])
const AGENT_SIDE = /(^|\.)(agentType|agent_type)$/
const SUBTYPE_SIDE = /(^|\.)subtype$/
const SQL_AGENT = /\bagent_type\s*(=|!=|<>|IN)\s*(\(|')/gi
const SQL_SUBTYPE = /\bsubtype\s*(=|!=|<>|IN)\s*(\(|')/gi

function sideCounter(text: string): Counter | null {
  const t = text.replace(/\?\./g, '.').replace(/\s+/g, '')
  if (AGENT_SIDE.test(t)) return 'agent'
  if (SUBTYPE_SIDE.test(t)) return 'subtype'
  return null
}

function measure(): Hit[] {
  const hits: Hit[] = []
  const files = glob.sync('src/**/*.{ts,tsx}', { cwd: ROOT, absolute: true, ignore: ['**/*.d.ts', 'src/core/kinds/**'] })
  for (const abs of files.sort()) {
    const file = repoRelative(ROOT, abs)
    const sf = ts.createSourceFile(abs, fs.readFileSync(abs, 'utf8'), ts.ScriptTarget.Latest, true, abs.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const at = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
    const add = (counter: Counter, n: ts.Node): void => { hits.push({ counter, file, line: at(n), text: n.getText(sf).split('\n')[0].slice(0, 100) }) }
    const visit = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && OPS.has(n.operatorToken.kind)) {
        const lit = (e: ts.Expression): boolean => ts.isStringLiteralLike(e)
        if (lit(n.right)) { const c = sideCounter(n.left.getText(sf)); if (c) add(c, n) }
        else if (lit(n.left)) { const c = sideCounter(n.right.getText(sf)); if (c) add(c, n) }
      }
      if (ts.isSwitchStatement(n)) {
        const c = sideCounter(n.expression.getText(sf))
        if (c) for (const clause of n.caseBlock.clauses) if (ts.isCaseClause(clause) && ts.isStringLiteralLike(clause.expression)) add(c, clause)
      }
      const text = ts.isStringLiteralLike(n) ? n.text : ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((s) => s.literal.text).join('') : null
      if (text !== null) {
        for (const _ of text.matchAll(SQL_AGENT)) add('agent', n)
        for (const _ of text.matchAll(SQL_SUBTYPE)) add('subtype', n)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return hits
}

interface AllowEntry { file: string; counter: Counter; reason: string }
const ALLOW = (JSON.parse(fs.readFileSync(path.join(__dirname, 'kind-literal-allowlist.json'), 'utf8')) as { entries: AllowEntry[] }).entries

function counted(): { agent: Hit[]; subtype: Hit[]; stale: string[] } {
  const all = measure()
  const stale = ALLOW.filter((a) => !all.some((h) => h.file === a.file && h.counter === a.counter)).map((a) => `${a.file} (${a.counter})`)
  const kept = all.filter((h) => !ALLOW.some((a) => a.file === h.file && a.counter === h.counter))
  return { agent: kept.filter((h) => h.counter === 'agent'), subtype: kept.filter((h) => h.counter === 'subtype'), stale }
}

const byFile = (hits: Hit[]): string => {
  const m = new Map<string, number>()
  for (const h of hits) m.set(h.file, (m.get(h.file) ?? 0) + 1)
  return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([f, n]) => `${String(n).padStart(4)}  ${f}`).join('\n')
}

describe('literal kind comparisons (Spec 072 T005)', () => {
  const c = counted()

  it('agent_type comparisons do not grow past the baseline', () => {
    expect(c.agent.length, `${c.agent.length} agent_type comparisons in ${new Set(c.agent.map((h) => h.file)).size} files (baseline ${AGENT_BASELINE}):\n${byFile(c.agent)}`)
      .toBeLessThanOrEqual(AGENT_BASELINE)
  })

  it('subtype comparisons do not grow past the baseline', () => {
    expect(c.subtype.length, `${c.subtype.length} subtype comparisons in ${new Set(c.subtype.map((h) => h.file)).size} files (baseline ${SUBTYPE_BASELINE}):\n${byFile(c.subtype)}`)
      .toBeLessThanOrEqual(SUBTYPE_BASELINE)
  })

  it('the baselines are not stale: lower them when comparisons are removed', () => {
    expect([c.agent.length, c.subtype.length]).toEqual([AGENT_BASELINE, SUBTYPE_BASELINE])
  })

  it('no allowlist entry outlives the comparison it excuses', () => {
    expect(c.stale).toEqual([])
    for (const a of ALLOW) expect(a.reason.trim().length, `${a.file} needs a reason`).toBeGreaterThan(10)
  })
})

// ── the tables ──────────────────────────────────────────────────────────────

/** The declaration that IS each table. Not a line number: lines moved the day after the plan was written. */
const TABLES: Array<{ id: number; file: string; anchor: RegExp; what: string }> = [
  { id: 1, file: 'src/core/db/event-write.ts', anchor: /const LOGGED_TIER\b/, what: 'LOGGED_TIER' },
  { id: 2, file: 'src/core/db/event-write.ts', anchor: /const PAUSE_EXEMPT_AGENT_TYPES\b/, what: 'PAUSE_EXEMPT_AGENT_TYPES' },
  { id: 3, file: 'src/core/ingest.ts', anchor: /const delayedCapture = /, what: 'delayedCapture' },
  { id: 4, file: 'src/core/ingest.ts', anchor: /const ACTIVE_TARGET_FALLBACK_TYPES\b/, what: 'ACTIVE_TARGET_FALLBACK_TYPES' },
  { id: 5, file: 'src/core/external-event-policy.ts', anchor: /const EXTERNAL_ALLOWED_AGENT_TYPES\b/, what: 'EXTERNAL_ALLOWED_AGENT_TYPES' },
  { id: 6, file: 'src/core/causes-resolver.ts', anchor: /export function resolveIncomingCauses\(/, what: 'start/end kind judgement' },
  { id: 7, file: 'src/core/socket-attribution.ts', anchor: /export function socketCausesFor\(/, what: 'socket-attributed kinds' },
  { id: 8, file: 'src/core/alert/scope-signal.ts', anchor: /export const SCOPE_ELIGIBLE\b/, what: 'scope-signal kinds' },
  { id: 9, file: 'src/core/activity-projection.ts', anchor: /const HTTP = new Set\(/, what: 'Activity group sets' },
  { id: 10, file: 'src/core/activity-projection.ts', anchor: /export function activityClassification\(/, what: 'activityClassification' },
  { id: 12, file: 'src/renderer/src/lib/timelineDomain.ts', anchor: /export const LANES = /, what: 'LANES / BANDS / toLane' },
  { id: 13, file: 'src/renderer/src/lib/timelineDomain.ts', anchor: /export const LANE_LABEL_KEYS\b/, what: 'LANE_LABEL_KEYS / agentTypeLabel' },
  { id: 14, file: 'src/core/event-registry.ts', anchor: /export function registerEventTypes\(/, what: 'plugin eventTypes' },
  { id: 15, file: 'src/renderer/src/lib/eventTitle.ts', anchor: /function rawEventTitle\(/, what: 'eventTitle' },
  { id: 16, file: 'src/renderer/src/components/SearchPanel.tsx', anchor: /function eventSummary\(/, what: 'search result title' },
  { id: 17, file: 'src/renderer/src/lib/timelineEvents.ts', anchor: /export function eventReader\(/, what: 'reader dispatch' },
  { id: 18, file: 'src/core/db/event-queries.ts', anchor: /export const HOUSEKEEPING_SQL\b/, what: 'HOUSEKEEPING_SQL' },
  { id: 19, file: 'src/core/db/event-queries.ts', anchor: /export const EVIDENCE_SQL\b/, what: 'EVIDENCE_SQL / isEvidence' },
  { id: 20, file: 'src/renderer/src/lib/timelineDomain.ts', anchor: /export function ioMark\(/, what: 'computeBadges / ioMark / dotShape' },
  { id: 21, file: 'src/renderer/src/lib/timelineIncremental.ts', anchor: /function isBoundary\(/, what: 'isBoundary' },
  { id: 22, file: 'src/renderer/src/lib/timelineCard.ts', anchor: /function metaOf\(/, what: 'timelineCard' },
  { id: 23, file: 'src/renderer/src/components/TranscriptView.tsx', anchor: /const TRANSCRIPT_BUCKETS\b/, what: 'Transcript inclusion' },
  { id: 24, file: 'src/core/export-plan.ts', anchor: /export function pauseWindowsFold\(/, what: 'export summary counts' },
  { id: 25, file: 'src/core/export-attachments.ts', anchor: /export function storedArtifactOf\(/, what: 'export attachments' },
  { id: 26, file: 'src/core/export-selection.ts', anchor: /\['http_response_chunk', 'ws_message', 'websocket_end'\]\.includes\(/, what: 'HTTP export companions' },
  { id: 27, file: 'src/core/db/do-not-export.ts', anchor: /export function getDoNotExportIds\(/, what: 'do-not-export chain' },
  { id: 29, file: 'src/renderer/src/lib/knownLists.ts', anchor: /function isHousekeeping\(/, what: 'housekeeping, third copy' },
  { id: 30, file: 'src/core/content-contract.ts', anchor: /export const BODY_SOURCE_PREDICATE\b/, what: 'content kinds' },
  { id: 31, file: 'src/renderer/src/lib/timelineSessionBands.ts', anchor: /export function buildSessionBands\(/, what: 'terminal bands' },
  { id: 32, file: 'src/renderer/src/lib/timelineEvents.ts', anchor: /export function collapseCommandPairs\(/, what: 'command_start hidden once paired' },
  { id: 33, file: 'src/renderer/src/components/ScopeStatus.tsx', anchor: /const SCOPE_SUBTYPES = new Set\(/, what: 'scope/config changed sets' }
]

/** Table ids folded into the registry, or deleted with the behaviour they served.
 *  Add the id here when the declaration goes; TABLE_BASELINE stays the plan's 31.
 *  #4 ACTIVE_TARGET_FALLBACK_TYPES: Spec 071 removed the global active target
 *  from ingest, so no row's target is decided by its kind any more.
 *  #27 the do-not-export chain: Spec 077 slice D7b deleted db/do-not-export.ts
 *  and its table; the operator's exclusion is a delivery mark now. */
const FOLDED: number[] = [4, 27]

describe('kind-keyed tables (Spec 072 T005)', () => {
  const live = TABLES.filter((t) => fs.existsSync(path.join(ROOT, t.file)) && t.anchor.test(fs.readFileSync(path.join(ROOT, t.file), 'utf8')))

  it('names the plan\'s tables, without #11 and #28 which are not kind tables', () => {
    expect(TABLES.map((t) => t.id)).toEqual(Array.from({ length: 33 }, (_, i) => i + 1).filter((n) => n !== 11 && n !== 28))
  })

  it('finds each table that has not been folded', () => {
    const missing = TABLES.filter((t) => !FOLDED.includes(t.id) && !live.includes(t))
    expect(missing.map((t) => `#${t.id} ${t.what}: ${t.file} no longer matches ${t.anchor}`)).toEqual([])
  })

  it('does not find a table that was declared folded', () => {
    expect(live.filter((t) => FOLDED.includes(t.id)).map((t) => `#${t.id} ${t.what}`)).toEqual([])
  })

  it('has as many tables as the baseline says, which only goes down', () => {
    expect(live.length, `${live.length} tables remain:\n${live.map((t) => `#${t.id} ${t.what}`).join('\n')}`).toBe(TABLE_BASELINE - FOLDED.length)
  })
})
