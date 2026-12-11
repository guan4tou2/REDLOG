// The row an added artifact becomes (#221, D36). One function writes it for
// every way a file is named: picked or dropped in the UI (`source: 'operator'`,
// main/ipc/artifacts.ts) and typed in a `redlog attach` command
// (`source: 'terminal'`, POST /api/artifact). Lives in core because the API
// server calls it and core does not import main.

import { addArtifact, artifactRelatedCommands, type ArtifactAddOutcome } from './artifacts'
import { ingestEvent } from './ingest'
import { queryEvents } from './db/event-queries'

const RELATED_WINDOW_MS = 24 * 60 * 60 * 1000

export interface ArtifactRowOptions {
  /** `operator`: picked or dropped in the UI. `terminal`: named in a `redlog attach` command. */
  source: 'operator' | 'terminal'
  engagementId: string
  operatorId: string
  /** The terminal that ran the command (`terminal` only): a non-empty string of at most 200 characters. */
  terminalId?: string
  /** The row's target, as `operatorSelectedTarget` decides it (UI paths only). */
  target?: { targetId?: string; targetVia?: 'operator-selected' }
  /** A zero-byte file is refused (`empty`) before anything is copied. */
  refuseEmpty?: boolean
}

/** Copy one file into the project and record the `artifact_added` row. */
export function addArtifactRow(projectDir: string, file: string, opts: ArtifactRowOptions): ArtifactAddOutcome {
  const r = addArtifact(projectDir, file, opts.refuseEmpty ? { refuseEmpty: true } : {})
  if (!r.ok) return r
  let related: ReturnType<typeof artifactRelatedCommands> = []
  try {
    related = artifactRelatedCommands(r.originalPath, r.mtime, queryEvents({
      agentType: 'shell', since: r.mtime - RELATED_WINDOW_MS, before: r.mtime + RELATED_WINDOW_MS, limit: 5000
    }))
  } catch { /* a hint only; the artifact is still recorded */ }
  const terminalId = opts.source === 'terminal' && opts.terminalId && opts.terminalId.length <= 200 ? opts.terminalId : undefined
  const ev = ingestEvent('file_transfer', {
    subtype: 'artifact_added',
    source: opts.source,
    path: r.originalPath,
    stored: r.stored,
    sha256: r.sha256,
    size: r.bytes,
    mtime: r.mtime,
    ...(r.duplicate ? { duplicate: true } : {}),
    ...(related.length > 0 ? { related_commands: related } : {}),
    ...(terminalId ? { terminalId } : {})
  }, { engagementId: opts.engagementId, operatorId: opts.operatorId, bypassPause: true, ...(opts.target ?? {}) })
  return { ...r, eventId: ev?.id ?? null, relatedCommands: related.length }
}
