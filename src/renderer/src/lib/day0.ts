// UI v2 §11 (P0-8): the three Day-0 cards of an empty project's Feed, each in
// one of six states. A card is verified only by a real event; setting it up
// is "waiting for data". Pure, so each card × state is tested on its own.
import type { HttpStepProgress } from '../components/HttpCaptureStep'

export const DAY0_CARDS = ['commands', 'browser', 'ai'] as const
export type Day0Card = typeof DAY0_CARDS[number]
export type Day0State = 'unset' | 'working' | 'waiting' | 'verified' | 'timeout' | 'failed'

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

export function browserState(p: HttpStepProgress | null): Day0State {
  if (!p) return 'unset'
  if (p.verified) return 'verified'
  if (p.proxy === 'failed' || p.proxy === 'unavailable' || p.error) return 'failed'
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

/** §11: the Feed shows its live list once every card is verified or put off. */
export function day0Done(states: Record<Day0Card, Day0State>, later: readonly Day0Card[]): boolean {
  return DAY0_CARDS.every((card) => states[card] === 'verified' || later.includes(card))
}

/** How long a typed command may take to arrive before the card says it timed
 *  out (§11: "60 秒內沒有收到指令"). It was 10 s on the old first-run screen. */
export const COMMANDS_TIMEOUT_MS = 60_000
