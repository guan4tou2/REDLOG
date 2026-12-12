// Only structured fields reach the preview and clipboard. Error messages,
// stack function names, arbitrary paths and URLs can all contain private text.
import { DEFAULT_ORDER } from './sidebarOrder'

export interface DiagnosticInput {
  version: string
  platform: string
  view: string
  error: { name?: string; message?: string; stack?: string }
}

const views = new Set<string>([...DEFAULT_ORDER, 'settings', 'transcript', 'scope', 'screenshots', 'loot'])
const types = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'AggregateError', 'DOMException'])

function frameLocations(stack: string): string[] {
  const frames: string[] = []
  for (const line of stack.slice(0, 32768).split('\n')) {
    if (!/^\s*at\s/.test(line)) continue
    // Only keep the process and line/column of a packaged app frame.
    // Even the JavaScript filename may have been supplied by the user.
    const location = line.replaceAll('\\', '/').trim().match(
      /\/app\.asar\/out\/(main|renderer|preload)\/[^?#\r\n]+\.m?js:(\d{1,8}):(\d{1,8})\)?$/
    )
    if (!location) continue
    const [, processName, row, column] = location
    frames.push('    at ' + processName + ':' + row + ':' + column)
    if (frames.length === 10) break
  }
  return frames
}

export function buildDiagnostics({ version, platform, view, error }: DiagnosticInput): string {
  const page = view.toLowerCase()
  let kind = 'Error'
  let frames: string[] = []
  try {
    if (typeof error.name === 'string' && types.has(error.name)) kind = error.name
    if (typeof error.stack === 'string') frames = frameLocations(error.stack)
  } catch { /* A thrown object's accessors may themselves throw. */ }
  return [
    'RedLog ' + version,
    'Platform: ' + platform,
    'View: ' + (views.has(page) ? page : 'unknown'),
    '',
    kind,
    ...frames
  ].join('\n')
}
