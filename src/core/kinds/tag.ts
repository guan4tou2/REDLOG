import type { KindTag } from './types'

export function kindTagOf(agentType: string, data: Record<string, unknown>): KindTag {
  const subtype = typeof data.subtype === 'string' ? data.subtype : ''
  return `${agentType}:${subtype}`
}
