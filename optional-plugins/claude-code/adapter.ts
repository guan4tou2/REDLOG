// Claude Code transcript adapter for the tailer host.
//
// Layout: `~/.claude/projects/<slug>/<session>.jsonl`, one JSON object per
// line. A subagent writes `<slug>/<session>/subagents/agent-<id>.jsonl`, with
// `agent-<id>.meta.json` beside it (see `subagentLink`). This file is pure parsing — the line-type whitelist, the parser, the
// subtype mapping and the `TailerAdapter` object. The sidecar, redaction,
// chain writes and session lifecycle are the host's (tailer-host.ts); the
// adapters are registered by agent-tailer.ts, alongside Codex.

import * as fs from 'fs'
import * as path from 'path'
import type { TailerAdapter, ParsedTurn } from '../../src/main/services/tailer-host'

// ─── Claude-Code-specific constants ─────────────────────────────────────────

const KNOWN_INGEST_TYPES = new Set([
  'user',
  'assistant',
  'tool_use',
  'tool_result',
  'tool_interrupted',
  'away_summary',
  'system'
])

const KNOWN_IGNORED_TYPES = new Set([
  'summary',
  'custom-title',
  'mode',
  'queue-operation',
  'attachment',
  'meta',
  // v0.7.5 G1 + v0.7.6 H1: real Claude Code metadata line types
  // observed in dogfood — silence schema-drift advisories.
  'last-prompt',
  'frame-link',
  'pr-link',
  // P2-6: observed in current Claude Code transcripts — suppress false
  // drift advisories. bridge-session and file-history-* may warrant
  // ingest in a future pass.
  'bridge-session',
  'atis-latch',
  'agent-name',
  'file-history-delta',
  'file-history-snapshot',
  'stop_hook_summary',
  // #15: the first line of a forked subagent's file. It names the parent
  // session and carries no message.
  'fork-context-ref'
])

// ─── Path helpers (Claude-format specific) ──────────────────────────────────

/** Read the first line whose parsed JSON has a `cwd` field. Metadata
 *  records (`summary`, `mode`, etc.) may lead — scan up to N units.
 *
 *  Bounded in bytes as well as lines: it runs each time a session registers,
 *  that is for every transcript whenever a project opens. A line longer than
 *  `maxLineBytes` (a pasted file, an image) is skipped without being held, and
 *  the scan stops after `maxScanBytes`; before, one long cwd-less line made it
 *  read and hold the whole transcript. */
export function readTranscriptCwd(sourcePath: string, maxScanLines = 50, maxScanBytes = 16 * 1024 * 1024, maxLineBytes = 1024 * 1024): string | null {
  let handle: number
  try { handle = fs.openSync(sourcePath, 'r') } catch { return null }
  try {
    const bufSize = 64 * 1024
    const buf = Buffer.alloc(bufSize)
    let line: Buffer[] = []
    let lineBytes = 0
    let scanned = 0
    let offset = 0
    while (scanned < maxScanLines && offset < maxScanBytes) {
      const n = fs.readSync(handle, buf, 0, Math.min(bufSize, maxScanBytes - offset), offset)
      if (n === 0) break
      offset += n
      let from = 0
      for (;;) {
        const nl = buf.indexOf(10, from)
        const end = nl < 0 || nl >= n ? n : nl
        if (lineBytes <= maxLineBytes) line.push(Buffer.from(buf.subarray(from, end)))
        lineBytes += end - from
        if (end === n) break
        // A complete line.
        scanned++
        if (lineBytes <= maxLineBytes) {
          const text = Buffer.concat(line).toString('utf-8').replace(/\r$/, '')
          if (text) {
            try {
              const obj = JSON.parse(text)
              if (typeof obj.cwd === 'string' && obj.cwd) return obj.cwd
            } catch { /* skip bad line */ }
          }
        }
        if (scanned >= maxScanLines) break
        line = []; lineBytes = 0
        from = end + 1
      }
    }
  } finally { try { fs.closeSync(handle) } catch { /* ignore */ } }
  return null
}

// ─── Line parser (Claude Code JSONL schema) ─────────────────────────────────

export function parseTranscriptLine(raw: Record<string, unknown>): ParsedTurn | ParsedTurn[] | null {
  const type = String(raw.type ?? '')
  if (!KNOWN_INGEST_TYPES.has(type)) {
    if (KNOWN_IGNORED_TYPES.has(type)) return null
    return { uuid: null, parentUuid: null, type }
  }
  const uuid = typeof raw.uuid === 'string' ? raw.uuid : null
  const parentUuid = typeof raw.parentUuid === 'string' ? raw.parentUuid : null
  const message = (raw.message as Record<string, unknown> | undefined) ?? {}
  const role = typeof message.role === 'string' ? message.role : undefined
  const content = message.content
  // Audit 2026-09-18 P2: capture source timestamp from the transcript line.
  const sourceTimestamp = typeof raw.timestamp === 'number' ? raw.timestamp
    : (typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) || undefined : undefined)

  /** Shared metadata fields applied to every turn from this line. */
  function applyMeta(t: ParsedTurn): ParsedTurn {
    if (typeof raw.isSidechain === 'boolean') t.isSidechain = raw.isSidechain
    if (typeof raw.version === 'string') t.version = raw.version
    if (typeof raw.gitBranch === 'string') t.gitBranch = raw.gitBranch
    if (typeof raw.promptId === 'string') t.promptId = raw.promptId
    if (typeof raw.permissionMode === 'string') t.permissionMode = raw.permissionMode
    if (typeof raw.isCompactSummary === 'boolean') t.isCompactSummary = raw.isCompactSummary
    if (typeof message.model === 'string') t.model = message.model
    if (typeof sourceTimestamp === 'number') t.sourceTimestamp = sourceTimestamp
    const usage = message.usage as Record<string, unknown> | undefined
    if (usage) {
      if (typeof usage.input_tokens === 'number') t.usageTokensIn = usage.input_tokens
      if (typeof usage.output_tokens === 'number') t.usageTokensOut = usage.output_tokens
      if (typeof usage.cache_creation_input_tokens === 'number') t.usageCacheCreation = usage.cache_creation_input_tokens
      if (typeof usage.cache_read_input_tokens === 'number') t.usageCacheRead = usage.cache_read_input_tokens
      const outputDetails = usage.output_tokens_details as Record<string, unknown> | undefined
      if (outputDetails && typeof outputDetails.thinking_tokens === 'number') t.usageThinkingTokens = outputDetails.thinking_tokens
    }
    if (typeof message.service_tier === 'string') t.serviceTier = message.service_tier
    if (typeof message.stop_reason === 'string') t.stopReason = message.stop_reason
    return t
  }

  // Audit 2026-09-18 P2-3: capture model refusals, API errors, permission decisions.
  if (type === 'system') {
    const subtype = typeof raw.subtype === 'string' ? raw.subtype : ''
    const INGESTED_SUBTYPES = new Set(['model_refusal_fallback', 'model_refusal_no_fallback', 'api_error'])
    if (!INGESTED_SUBTYPES.has(subtype)) return null
    const t: ParsedTurn = applyMeta({ uuid, parentUuid, type, role })
    t.systemSubtype = subtype
    if (typeof raw.apiRefusalCategory === 'string') t.refusalCategory = raw.apiRefusalCategory
    if (typeof raw.apiRefusalExplanation === 'string') t.refusalExplanation = raw.apiRefusalExplanation
    if (typeof raw.direction === 'string') t.refusalDirection = raw.direction
    if (typeof raw.originalModel === 'string') t.originalModel = raw.originalModel
    if (typeof raw.fallbackModel === 'string') t.fallbackModel = raw.fallbackModel
    if (typeof raw.errorType === 'string') t.errorType = raw.errorType
    if (typeof raw.errorMessage === 'string') t.errorMessage = raw.errorMessage
    return t
  }

  // Audit 2026-09-18 P2: multi-tool fix. A single JSONL line can carry N
  // tool_use or tool_result blocks in its content array. The old code iterated
  // the array and overwrote a single ParsedTurn on each hit, so only the LAST
  // block survived. Now we collect one ParsedTurn per block and return the
  // array; the host's processUnit already handles ParsedTurn[].
  if (type === 'tool_use' || type === 'tool_result') {
    if (Array.isArray(content)) {
      const turns: ParsedTurn[] = []
      for (const c of content) {
        if (!c || typeof c !== 'object') continue
        const cAny = c as Record<string, unknown>
        if (cAny.type === 'tool_use' && type === 'tool_use') {
          turns.push(applyMeta({
            uuid: turns.length === 0 ? uuid : (uuid ? `${uuid}:tu${turns.length}` : null),
            parentUuid,
            type: 'tool_use',
            role,
            toolName: typeof cAny.name === 'string' ? cAny.name : undefined,
            toolUseId: typeof cAny.id === 'string' ? cAny.id : undefined,
            toolInput: (cAny.input && typeof cAny.input === 'object')
              ? (cAny.input as Record<string, unknown>) : undefined
          }))
        }
        if (cAny.type === 'tool_result' && type === 'tool_result') {
          let toolOutput: string | undefined
          let imgCount = 0
          const rc = cAny.content
          if (typeof rc === 'string') {
            toolOutput = rc
          } else if (Array.isArray(rc)) {
            const parts: string[] = []
            for (const rr of rc) {
              if (rr && typeof rr === 'object') {
                if ((rr as Record<string, unknown>).type === 'text') {
                  const txt = (rr as Record<string, unknown>).text
                  if (typeof txt === 'string') parts.push(txt)
                } else if ((rr as Record<string, unknown>).type === 'image') {
                  imgCount++
                }
              }
            }
            toolOutput = parts.join('\n')
          }
          const trTurn: ParsedTurn = applyMeta({
            uuid: turns.length === 0 ? uuid : (uuid ? `${uuid}:tr${turns.length}` : null),
            parentUuid,
            type: 'tool_result',
            role,
            toolUseId: typeof cAny.tool_use_id === 'string' ? cAny.tool_use_id : undefined,
            toolOutput
          })
          if (imgCount > 0) trTurn.imageBlockCount = imgCount
          turns.push(trTurn)
        }
      }
      if (turns.length === 0) return applyMeta({ uuid, parentUuid, type, role })
      if (turns.length === 1) return turns[0]
      return turns
    }
    return applyMeta({ uuid, parentUuid, type, role })
  }

  // Assistant / user lines: may embed tool blocks alongside text.
  if (Array.isArray(content)) {
    const parts: string[] = []
    let hasThink = false
    const toolTurns: ParsedTurn[] = []
    for (const c of content) {
      if (!c || typeof c !== 'object') continue
      const cAny = c as Record<string, unknown>
      if (cAny.type === 'text' && typeof cAny.text === 'string') parts.push(cAny.text)
      else if (cAny.type === 'thinking') hasThink = true
      else if (cAny.type === 'tool_use' && type === 'assistant') {
        toolTurns.push(applyMeta({
          uuid: uuid ? `${uuid}:tu${toolTurns.length}` : null,
          parentUuid: uuid,
          type: 'tool_use',
          role,
          toolName: typeof cAny.name === 'string' ? cAny.name : undefined,
          toolUseId: typeof cAny.id === 'string' ? cAny.id : undefined,
          toolInput: (cAny.input && typeof cAny.input === 'object')
            ? (cAny.input as Record<string, unknown>) : undefined
        }))
      } else if (cAny.type === 'tool_result' && type === 'user') {
        let toolOutput: string | undefined
        let imgCount = 0
        const rc = cAny.content
        if (typeof rc === 'string') {
          toolOutput = rc
        } else if (Array.isArray(rc)) {
          const rParts: string[] = []
          for (const rr of rc) {
            if (rr && typeof rr === 'object') {
              if ((rr as Record<string, unknown>).type === 'text') {
                const txt = (rr as Record<string, unknown>).text
                if (typeof txt === 'string') rParts.push(txt)
              } else if ((rr as Record<string, unknown>).type === 'image') {
                imgCount++
              }
            }
          }
          toolOutput = rParts.join('\n')
        }
        const trTurn: ParsedTurn = applyMeta({
          uuid: uuid ? `${uuid}:tr${toolTurns.length}` : null,
          parentUuid: uuid,
          type: 'tool_result',
          role,
          toolUseId: typeof cAny.tool_use_id === 'string' ? cAny.tool_use_id : undefined,
          toolOutput
        })
        if (imgCount > 0) trTurn.imageBlockCount = imgCount
        toolTurns.push(trTurn)
      }
    }
    const t: ParsedTurn = applyMeta({ uuid, parentUuid, type, role })
    t.textContent = parts.join('\n')
    if (hasThink) t.hasThinking = true
    // P2-3: extract permission decision fields from user-type lines.
    if (type === 'user') {
      if (typeof raw.toolDenialKind === 'string') t.toolDenialKind = raw.toolDenialKind
      if (typeof raw.toolResultRemedy === 'string') t.toolResultRemedy = raw.toolResultRemedy
    }
    if (toolTurns.length === 0) return t
    return [t, ...toolTurns]
  } else if (typeof content === 'string') {
    const t: ParsedTurn = applyMeta({ uuid, parentUuid, type, role })
    t.textContent = content
    // P2-3: extract permission decision fields from user-type lines.
    if (type === 'user') {
      if (typeof raw.toolDenialKind === 'string') t.toolDenialKind = raw.toolDenialKind
      if (typeof raw.toolResultRemedy === 'string') t.toolResultRemedy = raw.toolResultRemedy
    }
    return t
  }
  const fallback: ParsedTurn = applyMeta({ uuid, parentUuid, type, role })
  // P2-3: extract permission decision fields from user-type lines.
  if (type === 'user') {
    if (typeof raw.toolDenialKind === 'string') fallback.toolDenialKind = raw.toolDenialKind
    if (typeof raw.toolResultRemedy === 'string') fallback.toolResultRemedy = raw.toolResultRemedy
  }
  return fallback
}

// ─── Subagent links (#15) ───────────────────────────────────────────────────
//
// What a subagent file records, from Claude Code 2.1 transcripts on macOS:
// - every line carries `agentId`, equal to the `<id>` in `agent-<id>.jsonl`,
//   and `isSidechain: true`;
// - every line's `sessionId` names the session whose tool call started the
//   agent. It is usually the directory the file sits in; a file can sit under
//   another (later) session's directory and still name the first one, so the
//   line's value wins and the directory is the fallback;
// - `agent-<id>.meta.json` holds `toolUseId`, the `tool_use` id of the Agent
//   (or Task) call. It is often written a fraction of a second after the
//   first lines, so early rows can lack it;
// - in the parent session, that call's tool result line carries
//   `toolUseResult.agentId`. Older or resumed transcripts can lack it.
// Nothing in the subagent's own lines names the spawning tool call.

const SUBAGENT_FILE = /[\\/]([^\\/]+)[\\/]subagents[\\/]agent-([^\\/]+)\.jsonl$/
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/
const safeId = (v: unknown): string | undefined => typeof v === 'string' && SAFE_ID.test(v) ? v : undefined

/** Spawning tool_use ids already read, by subagent file. A missing meta file
 *  is not remembered: it is read again for the next line. */
const toolUseIdByFile = new Map<string, string>()

function readSpawnToolUseId(sourcePath: string): string | undefined {
  const known = toolUseIdByFile.get(sourcePath)
  if (known) return known
  try {
    const meta = JSON.parse(fs.readFileSync(sourcePath.replace(/\.jsonl$/, '.meta.json'), 'utf-8')) as Record<string, unknown>
    const id = safeId(meta.toolUseId)
    if (id) {
      if (toolUseIdByFile.size > 1000) toolUseIdByFile.clear()
      toolUseIdByFile.set(sourcePath, id)
    }
    return id
  } catch { return undefined }
}

/** The parent session and spawning tool call for a line of a subagent file,
 *  or null when `sourcePath` is not one. */
function subagentLink(sourcePath: string | undefined, raw: Record<string, unknown>): { agentId?: string; parentSessionId?: string; parentToolUseId?: string } | null {
  const m = sourcePath ? SUBAGENT_FILE.exec(sourcePath) : null
  if (!m || !sourcePath) return null
  return {
    agentId: safeId(raw.agentId) ?? safeId(m[2]),
    parentSessionId: safeId(raw.sessionId) ?? safeId(m[1]),
    parentToolUseId: readSpawnToolUseId(sourcePath)
  }
}

function addLinks(result: ParsedTurn | ParsedTurn[] | null, raw: Record<string, unknown>, sourcePath: string | undefined): ParsedTurn | ParsedTurn[] | null {
  if (!result) return result
  const turns = Array.isArray(result) ? result : [result]
  const link = subagentLink(sourcePath, raw)
  if (link) for (const t of turns) {
    if (link.agentId) t.agentId = link.agentId
    if (link.parentSessionId) t.parentSessionId = link.parentSessionId
    if (link.parentToolUseId) t.parentToolUseId = link.parentToolUseId
  }
  // The tool result of an Agent call names the agent it started. One line
  // holds one `toolUseResult`, so it is only attributed when the line has
  // exactly one tool result.
  const tur = raw.toolUseResult
  const spawned = tur && typeof tur === 'object' ? safeId((tur as Record<string, unknown>).agentId) : undefined
  if (spawned) {
    const results = turns.filter((t) => t.type === 'tool_result')
    if (results.length === 1) results[0].spawnedAgentId = spawned
  }
  return result
}

// ─── Subtype mapping (Claude type → RedLog event subtype) ───────────────────

function subtypeForClaude(t: ParsedTurn): string {
  switch (t.type) {
    case 'user': return t.isCompactSummary ? 'compact_summary' : 'user_message'
    case 'assistant': return t.hasThinking && !t.textContent ? 'thinking' : 'assistant_message'
    case 'tool_use': return 'tool_call'
    case 'tool_result': return 'tool_result'
    case 'tool_interrupted': return 'tool_interrupted'
    case 'away_summary': return 'away_summary'
    case 'system': {
      if (t.systemSubtype?.startsWith('model_refusal')) return 'model_refusal'
      if (t.systemSubtype === 'api_error') return 'api_error'
      return t.systemSubtype ?? 'system'
    }
    default: return t.type
  }
}

// ─── Claude Code adapter object ─────────────────────────────────────────────

export const claudeCodeAdapter: TailerAdapter = {
  agentKind: 'claude-code',
  transcriptGlob: '~/.claude/projects/**/*.jsonl',
  perMessageDir: false,
  knownIngestTypes: KNOWN_INGEST_TYPES,
  knownIgnoredTypes: KNOWN_IGNORED_TYPES,
  resolveCwd(sourcePath: string): string | null {
    return readTranscriptCwd(sourcePath)
  },
  parseUnit(rawContent: string, sourcePath?: string): ParsedTurn | ParsedTurn[] | null {
    let obj: Record<string, unknown>
    try { obj = JSON.parse(rawContent) as Record<string, unknown> } catch { return null }
    if (!obj || typeof obj !== 'object') return null
    if (KNOWN_IGNORED_TYPES.has(String(obj.type)) && typeof obj.uuid === 'string') return { uuid: obj.uuid, parentUuid: typeof obj.parentUuid === 'string' ? obj.parentUuid : null, type: String(obj.type) }
    try { return addLinks(parseTranscriptLine(obj), obj, sourcePath) } catch { return null }
  },
  // Claude's `/compact` inserts a shorter head; source-shrink detection is
  // the default host behaviour, so no override needed.
  subtypeFor: subtypeForClaude
}

/** Tests and cross-platform setups point the adapter at another root. */
export function overrideClaudeProjectsDir(root: string): void {
  claudeCodeAdapter.transcriptRoot = root
  ;(claudeCodeAdapter as { transcriptGlob: string }).transcriptGlob =
    path.join(root, '**', '*.jsonl')
}

/** The optional plugin contract. Loaded only after installation and project authorization. */
export function createAdapter(root: string): TailerAdapter {
  overrideClaudeProjectsDir(root)
  claudeCodeAdapter.transcriptRoot = root
  return claudeCodeAdapter
}
