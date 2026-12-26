// Spec 074 FR-040, T045: the body index has one writer, the heavy query
// worker. Main does not write it: what it used to do in place (link a scanner
// row after its commit, prune a saved body retention deleted) it hands to the
// worker as a derived op, in the order it happened.
//
// Nothing about an answer waits on an op. A row the index has not reached is
// read from its source by every reader (readPlan); a pruned body's ref is
// re-verified against its file. An op is how the shared index catches up
// without a full walk, not how a search stays correct.
import type { RedLogEvent } from './db/events'
import { getProjectDir } from './db/index'
import { linkHttpBodyEvent, pruneHttpBodyIndex, pruneSavedFileIndex, wakeHttpBodyIndexCatchUp } from './http-body-index'

export type DerivedOp =
  | { op: 'link-body'; projectDir: string; event: Pick<RedLogEvent, 'id' | 'data' | 'engagementId'> & { agentType?: string } }
  | { op: 'prune-body'; projectDir: string; sha256: string }
  | { op: 'prune-saved'; projectDir: string; file: string }
  /** Rows the index has not reached are waiting: run catch-up. */
  | { op: 'wake'; projectDir: string }

/** Where main's ops go: the query service of the open project. Unset (tests,
 *  a CLI), an op is applied here, by whatever writer this process is. */
let sink: ((op: DerivedOp) => void) | null = null
export function setDerivedOpSink(next: ((op: DerivedOp) => void) | null): void {
  sink = next
}

export function sendDerivedOp(op: DerivedOp): void {
  if (sink) sink(op)
  else applyDerivedOp(op)
}

/** The writer's side: the heavy worker applies what main sent. */
export function applyDerivedOp(op: DerivedOp): void {
  switch (op.op) {
    case 'link-body': linkHttpBodyEvent(op.event, op.projectDir); break
    case 'prune-body': pruneHttpBodyIndex(op.sha256, op.projectDir); break
    case 'prune-saved': pruneSavedFileIndex(op.file, op.projectDir); break
    case 'wake': break
  }
  // Every op is followed by a slice: a link or prune moves rows the
  // watermark has to pass again.
  wakeHttpBodyIndexCatchUp(op.projectDir)
}

export const linkBodyEvent = (event: Extract<DerivedOp, { op: 'link-body' }>['event'], projectDir = getProjectDir()): void =>
  sendDerivedOp({ op: 'link-body', projectDir, event: { id: event.id, data: event.data, engagementId: event.engagementId, agentType: event.agentType } })
export const pruneBody = (sha256: string, projectDir = getProjectDir()): void => sendDerivedOp({ op: 'prune-body', projectDir, sha256 })
export const pruneSavedFile = (file: string, projectDir = getProjectDir()): void => sendDerivedOp({ op: 'prune-saved', projectDir, file })
