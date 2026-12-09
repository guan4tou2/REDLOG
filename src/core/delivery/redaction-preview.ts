import type { ExportFormat } from '../export-capabilities'
import type { DeliverableRow } from './deliver'
import { redactionMarkerRules, type RedactionHit, type RedactionRuleId } from './redact'

const PREVIEW_LIMIT = 100

const SOURCE = {
  shell: 'terminal', scanner: 'http', marker: 'mark', agent: 'agent'
} as const

const FIELD = {
  command: 'command', stdout: 'stdout', stderr: 'stderr',
  output: 'output', output_body: 'output', output_preview: 'output',
  request_headers: 'requestHeaders', response_headers: 'responseHeaders',
  request_body: 'requestBody', request_body_preview: 'requestBody',
  response_body: 'responseBody', response_body_preview: 'responseBody', response_preview: 'responseBody',
  cookies: 'cookies', set_cookies: 'cookies', url: 'url',
  ws_body: 'webSocketBody', tcp_body: 'tcpBody', tool_input: 'toolInput',
  title: 'title', notes: 'notes', params: 'parameters'
} as const

export interface FileRedactionPreview {
  fields: number
  entries: Array<{
    at: number
    source: typeof SOURCE[keyof typeof SOURCE] | 'event'
    field: typeof FIELD[keyof typeof FIELD] | 'previousCommand' | 'hostname' | 'other'
    rules: RedactionRuleId[]
  }>
}

export type ObserveFileRedaction = (row: DeliverableRow, hits: readonly RedactionHit[], hostnameChanged: boolean) => void

export function previewsRedactedFields(format: ExportFormat): boolean {
  return format !== 'bundle'
}

function fieldLabel(pointer: string): FileRedactionPreview['entries'][number]['field'] {
  if (pointer === '/bookmark/context/lastCommand') return 'previousCommand'
  const root = pointer.split('/', 3)[1] as keyof typeof FIELD
  return Object.hasOwn(FIELD, root) ? FIELD[root] : 'other'
}

/** Report only string leaves in the serialized HAR that gained a mask.
 * Both sides went through the same projection and existing manual masks. */
export function observeHarRedaction(preview: FileRedactionPreview, at: number, before: unknown, after: unknown): void {
  const walk = (oldValue: unknown, value: unknown, path: string[]): void => {
    if (oldValue === value) return
    if (typeof value === 'string') {
      const rules = redactionMarkerRules(value, oldValue)
      if (!rules.length) return
      preview.fields++
      if (preview.entries.length >= PREVIEW_LIMIT) return
      const [side, name] = path
      const field = name === 'headers' ? (side === 'request' ? 'requestHeaders' : 'responseHeaders')
        : name === 'cookies' ? 'cookies'
          : name === 'queryString' ? 'parameters'
            : name === 'postData' ? 'requestBody'
              : name === 'content' || path.includes('streamChunks') ? 'responseBody'
                : path.includes('webSocketMessages') ? 'webSocketBody'
                  : path.at(-1) === 'url' ? 'url' : 'other'
      preview.entries.push({ at, source: 'http', field, rules })
    } else if (value !== null && typeof value === 'object') {
      const old = oldValue as Record<string, unknown> | null | undefined
      for (const [key, child] of Object.entries(value)) walk(old?.[key], child, [...path, key])
    }
  }
  walk(before, after, [])
}

/** Keep the exact total while limiting the preview IPC payload. A label comes
 * from the closed table above, even when an input uses a secret as a JSON key. */
export function observeFileRedaction(preview: FileRedactionPreview): ObserveFileRedaction {
  return (row, hits, hostnameChanged) => {
    const byField = new Map<string, RedactionRuleId[]>()
    for (const hit of hits) {
      const rules = byField.get(hit.field)
      if (rules) rules.push(hit.rule)
      else byField.set(hit.field, [hit.rule])
    }
    preview.fields += byField.size + Number(hostnameChanged)
    const agent = row.agentType as keyof typeof SOURCE
    const source = Object.hasOwn(SOURCE, agent) ? SOURCE[agent] : 'event'
    if (hostnameChanged && preview.entries.length < PREVIEW_LIMIT) {
      preview.entries.push({ at: row.timestamp, source, field: 'hostname', rules: ['pii'] })
    }
    for (const [pointer, rules] of byField) {
      if (preview.entries.length >= PREVIEW_LIMIT) break
      preview.entries.push({ at: row.timestamp, source, field: fieldLabel(pointer), rules })
    }
  }
}
