// C3.2(a) PR B2d-2: what main and the re-export worker say to each other.
// Main sends the job in workerData; the worker answers with these replies.

import type { ReexportRefusal } from '../../core/bundle-import/reexport'

export interface ReexportJob {
  viewDir: string
  outRoot: string
  forbidden: string[]
  signer: { operatorId: string; operatorName: string } | null
  /** The chosen project's mask words and the plugin literals (main reads both). */
  denylist: string[]
  verifierPath: string
}

export type ReexportReply =
  | { t: 'reserved'; finalDir: string; work: string }
  | { t: 'done'; outDir: string; signed: boolean; remasked: number }
  | { t: 'refused'; code: ReexportRefusal }
  | { t: 'cancelled' }
  | { t: 'failed' }
