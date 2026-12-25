// The part of a stored row the judging code reads (Spec 077 T013 (a)).
//
// `deliver`'s `snapshot` holds every row of the project at once, so it holds
// rows cut down to the fields the judging code reads. Measured once, locally,
// on 200,000 synthetic rows: whole rows held about 298 MB of heap, judging rows
// about 93 MB. Cutting a row down is only safe if nothing that judges it reads
// a field the cut row does not carry — a missing field does not throw, it
// changes an answer, and a row that should be withheld would leave.
//
// Two guards close that, and both are part of this slice:
//
//   1. The compiler. `SelectorRow['data']` and `TargetRow['data']` are
//      `JudgingData`, so a read of any other key inside `src/core/delivery/`
//      does not compile (`TS2339`). `KEYS` below is the one place the list is
//      written, so the compiler also fails when the type grows and the table
//      does not.
//   2. A test, for the two shared files the compiler cannot guard:
//      `activity-projection.ts` and `operation-pair-key.ts` take
//      `Record<string, unknown>` and read `data` untyped.
//      `test/delivery/judging-row.test.ts` records which keys they read.
//
// ── Which keys, and which file reads each ──────────────────────────────────
//
// Read by the typed files (`selectors.ts`, `state.ts`, `target.ts`):
//
//   subtype       `isDeliveryMark` — is this row a `system:delivery_mark`
//   command, cwd  command and directory rules in `rules.ts`
//   flow_id       the `flow_ids` selector, and `indexRows`' by-flow index
//   terminalId    the `terminal` selector, and `state.ts`'s operation terminal
//   session_id    the `ai_session` selector
//   _ingest       `target.ts`'s `target_via` and producer stamp
//   _causes       the source row of a derived row (`target.ts`, `state.ts`)
//
// Read by the two shared files, through `activityKey`, `operationKey`,
// `activityClassification` and `isScopeVerdict`:
//
//   subtype, flow_id, source, transcript_uuid, agent, session_id, terminalId
//   (activity-projection.ts), and agent, shell, session_id, terminalId,
//   tool_use_id, command_id (operation-pair-key.ts).
//
// `activityClassification` also reads `tool_name` and `distance`. They decide
// its `toolAction` and `action`, which no delivery code reads: delivery reads
// `.provider` only. They are therefore not in the list, and a judging row does
// not carry them.
//
// Pure: no database, no file, no clock, no module state.

import { KEY_CHANGE_FIELDS, KEY_CHANGE_SUBTYPE, keyChangeShapeProblem } from '../signer-keys'
import { kindTagOf } from '../kinds/tag'
import { isContentFreeGap } from '../gap-contract'

/** The keys of a stored row's `data` that the judging code reads.
 *
 *  A `type`, not an `interface`: a type alias of an object literal may be
 *  passed where `Record<string, unknown>` is expected (`operationKey`,
 *  `activityClassification`), and an interface may not. */
export type JudgingData = {
  subtype?: unknown
  command?: unknown
  cwd?: unknown
  target_name?: unknown
  server_addr?: unknown
  server_addr_via?: unknown
  command_id?: unknown
  tool_use_id?: unknown
  agent?: unknown
  shell?: unknown
  session_id?: unknown
  terminalId?: unknown
  flow_id?: unknown
  source?: unknown
  transcript_uuid?: unknown
  _ingest?: unknown
  _causes?: unknown
  publicKey?: unknown
  previousPublicKey?: unknown
  fingerprint?: unknown
  reason?: unknown
  endorsement?: unknown
  gap_contract?: unknown
  /** A screenshot's trigger: one outside the allowlist is withheld unless
   *  picked (state.ts `isAutomaticScreenshot`). */
  trigger?: unknown
  /** A screenshot's file: a name the agent wrote for an automatic trigger
   *  makes the row automatic whatever its trigger says (state.ts). */
  filename?: unknown
  filePath?: unknown
}

/** A stored row, as much of it as the judging code reads. */
export interface JudgingRow {
  id: string
  createdAt?: number
  timestamp: number
  engagementId: string
  sessionId: string
  agentType: string
  targetId: string | null
  data: JudgingData
}

/** The list, once. A `Record<keyof JudgingData, true>` so the compiler fails
 *  when the type grows and this table does not; `judgingRow` copies exactly
 *  these keys. Not exported: the test pins the list from its own side. */
const KEYS: Record<keyof JudgingData, true> = {
  subtype: true,
  command: true,
  cwd: true,
  target_name: true,
  server_addr: true,
  server_addr_via: true,
  command_id: true,
  tool_use_id: true,
  agent: true,
  shell: true,
  session_id: true,
  terminalId: true,
  flow_id: true,
  source: true,
  transcript_uuid: true,
  _ingest: true,
  _causes: true,
  publicKey: true,
  previousPublicKey: true,
  fingerprint: true,
  reason: true,
  endorsement: true,
  gap_contract: true,
  trigger: true,
  filename: true,
  filePath: true
}

/** Spec 073 FR-039: the five fields of a signing-key change are carried only
 *  for a row that is exactly one (`keyChangeShapeProblem`), so
 *  `isSigningKeyChange` reads the same answer from a judging row as from the
 *  stored row: a row with any other field loses them and is judged as any
 *  other row. */
const KEY_CHANGE_KEYS = new Set<string>(KEY_CHANGE_FIELDS)
/** #4: likewise `gap_contract` and `reason` are carried only for a row that is
 *  exactly a content-free gap (`gap-contract.ts`), so the copy says the same as
 *  the stored row to `isContentFreeGapRow`. */
const GAP_KEYS = new Set<string>(['gap_contract', 'reason'])

/** A copy of `row` that carries only what the judging code reads.
 *
 *  A key is copied when the row's `data` has it as its own property. Values
 *  are copied as they are: `_ingest` and
 *  `_causes` are small and are not cut further. Never returns the row it was
 *  given, and never changes it. */
export function judgingRow(row: JudgingRow): JudgingRow {
  const source = row.data
  const data: JudgingData = {}
  const keyChange = kindTagOf(row.agentType, source) === `system:${KEY_CHANGE_SUBTYPE}` && keyChangeShapeProblem(source as Record<string, unknown>) === null
  const gap = isContentFreeGap(row.agentType, source)
  for (const key of Object.keys(KEYS) as Array<keyof JudgingData>) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue
    const guarded = KEY_CHANGE_KEYS.has(key) || GAP_KEYS.has(key)
    if (guarded && !(KEY_CHANGE_KEYS.has(key) && keyChange) && !(GAP_KEYS.has(key) && gap)) continue
    data[key] = source[key]
  }
  return {
    id: row.id,
    timestamp: row.timestamp,
    ...(row.createdAt === undefined ? {} : { createdAt: row.createdAt }),
    engagementId: row.engagementId,
    sessionId: row.sessionId,
    agentType: row.agentType,
    targetId: row.targetId,
    data
  }
}
