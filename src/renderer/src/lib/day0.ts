// The Day-0 screen of an empty project's Feed (UI v2 §11): the state of each
// source. Only a real event says a source records; setting it up is "waiting
// for data". Pure, so each source and state is tested on its own.
import { sourceHoldsAgentType } from '../../../core/event-source'
import type { RedLogEvent } from '../../../core/db/events'
import type { HttpStepProgress } from '../components/HttpCaptureStep'

export type Day0Card = 'commands' | 'browser' | 'ai'
/** `recorded`: browser traffic arrived, HTTPS capture is not verified yet. */
export type Day0State = 'unset' | 'working' | 'waiting' | 'recorded' | 'verified' | 'timeout' | 'failed'

export interface CommandsSignals {
  /** A real shell event arrived (commandEvidence). */
  verified: boolean
  /** The event read or the environment check failed. */
  readFailed: boolean
  preflightFailed: boolean
  /** Something stops capture: a missing dependency or the execution policy. */
  blocked: boolean
  /** Dependencies are being prepared or installed, or a terminal hook is being installed. */
  working: boolean
  /** The operator opened a terminal or typed, and nothing has arrived yet. */
  attempted: boolean
  /** No command arrived within COMMANDS_TIMEOUT_MS of the first keystroke. */
  timedOut: boolean
}

export function commandsState(s: CommandsSignals): Day0State {
  if (s.verified) return 'verified'
  if (s.working) return 'working'
  if (s.readFailed || s.preflightFailed || s.blocked) return 'failed'
  if (s.timedOut) return 'timeout'
  if (s.attempted) return 'waiting'
  return 'unset'
}

export function browserState(p: HttpStepProgress | null, recorded = false): Day0State {
  if (!p) return recorded ? 'recorded' : 'unset'
  if (p.verified) return 'verified'
  if (p.proxy === 'failed' || p.proxy === 'unavailable' || p.error) return 'failed'
  if (recorded) return 'recorded'
  if (p.busy || p.proxy === 'starting') return 'working'
  if (p.timedOut) return 'timeout'
  if (p.proxy === 'running') return 'waiting'
  return 'unset'
}

/** The AI card has no setup of its own here (Settings > Agents does it), so it
 *  is unset until an agent event arrives, or failed when the read failed. */
export function aiState(s: { verified: boolean; readFailed: boolean; configured?: boolean }): Day0State {
  if (s.verified) return 'verified'
  if (s.readFailed) return 'failed'
  // An agent's capture is set up and nothing has arrived yet.
  if (s.configured) return 'waiting'
  return 'unset'
}

/** A shell row that holds output: inline, or saved beside the project. A
 *  command row alone says nothing about its output. */
export function carriesOutput(e: Pick<RedLogEvent, 'agentType' | 'data'>): boolean {
  if (!sourceHoldsAgentType('command', e.agentType)) return false
  const d = e.data as Record<string, unknown>
  const held = (key: 'stdout' | 'stderr'): boolean => {
    const inline = d[key]
    const ref = d[`${key}_ref`]
    return (typeof inline === 'string' && inline.trim() !== '') || (typeof ref === 'object' && ref !== null)
  }
  return held('stdout') || held('stderr')
}

/** How long a typed command may take to arrive before the card says it timed
 *  out (§11: "60 秒內沒有收到指令"). It was 10 s on the old first-run screen. */
export const COMMANDS_TIMEOUT_MS = 60_000
