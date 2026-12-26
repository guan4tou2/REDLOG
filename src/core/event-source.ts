// UI v2 §2 / §13.7: the Feed's source chips (Command, Browser, AI, Markers,
// Other). Each chip is a set of agent types, and "Other" is every type the
// named chips do not hold, so a new agent type lands somewhere instead of
// nowhere. The shared filter carries the chip's name; this is the one place
// it becomes agent types (event-queries.ts appendEventFilter).

export const EVENT_SOURCES = ['command', 'browser', 'ai', 'marker', 'other'] as const
export type EventSource = typeof EVENT_SOURCES[number]

// Browser is what the proxy and the browser record: `scanner` carries the
// proxy's connection and WebSocket rows beside HTTP, and they stay together.
const SOURCE_AGENT_TYPES: Readonly<Record<Exclude<EventSource, 'other'>, readonly string[]>> = {
  command: ['shell'],
  browser: ['scanner', 'browser', 'http_navigation'],
  ai: ['agent'],
  marker: ['marker']
}

export function isEventSource(value: unknown): value is EventSource {
  return typeof value === 'string' && (EVENT_SOURCES as readonly string[]).includes(value)
}

/** The agent types a source keeps (`in`), or, for "Other", the ones it
 *  leaves out (`notIn`). */
export function sourceAgentTypes(source: EventSource): { in: readonly string[] } | { notIn: readonly string[] } {
  if (source === 'other') return { notIn: Object.values(SOURCE_AGENT_TYPES).flat() }
  return { in: SOURCE_AGENT_TYPES[source] }
}

/** Whether `source` keeps rows of `agentType`; an unknown source keeps none. */
export function sourceHoldsAgentType(source: string, agentType: string): boolean {
  if (!isEventSource(source)) return false
  const types = sourceAgentTypes(source)
  return 'in' in types ? types.in.includes(agentType) : !types.notIn.includes(agentType)
}
