// C3.2(a) PR B2c, #315 item 9: what the IPC gate answers in place of a
// channel's own return (src/main/ipc/gate.ts): `view-read-only` for a `deny`
// channel in a bundle view, `ipc-gate-breached` for every channel after a
// breach. The preload turns either answer into a rejection, so a caller sees
// it on the path it already has for a failed call, and never reads the
// refusal as the shape it expected.

export const GATE_REFUSALS = Object.freeze(['view-read-only', 'ipc-gate-breached'] as const)
export type GateRefusal = typeof GATE_REFUSALS[number]

/** The DOM event the preload fires on `window` when a call answered
 *  `ipc-gate-breached`; the page shows the breach banner on it. */
export const GATE_BREACHED_EVENT = 'redlog:ipc-gate-breached'

/** The refusal an answer is, or null for any other answer. */
export function gateRefusal(answer: unknown): GateRefusal | null {
  if (!answer || typeof answer !== 'object') return null
  const a = answer as { ok?: unknown; error?: unknown }
  return a.ok === false && (GATE_REFUSALS as readonly unknown[]).includes(a.error) && Object.keys(a).length === 2 ? a.error as GateRefusal : null
}

/** An invoke whose gate refusals reject with an Error whose message is the
 *  refusal (an Error's class does not cross the context bridge; its message does). */
export function refusingInvoke<A extends unknown[]>(invoke: (channel: string, ...args: A) => Promise<unknown>, onRefused?: (refusal: GateRefusal) => void) {
  return async (channel: string, ...args: A): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const answer = await invoke(channel, ...args)
    const refused = gateRefusal(answer)
    if (refused) { onRefused?.(refused); throw new Error(refused) }
    return answer
  }
}
