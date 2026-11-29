import { settingsTarget } from './navigation'

type Translate = (key: string, vars?: Record<string, string | number>) => string

const SOURCE_LABEL_KEYS: Readonly<Record<string, string>> = {
  terminal: 'capture.terminal',
  mitmproxy: 'capture.mitmproxy',
  'agent-claude-code': 'capture.agentClaudeCode',
  'agent-codex': 'capture.agentCodex',
  screenshot: 'capture.screenshot',
  'browser-console': 'capture.browserConsole',
  'process-monitor': 'capture.processMonitor',
  'connection-monitor': 'capture.connectionMonitor',
  'file-watcher': 'capture.fileWatcher'
}

export function captureSourceLabel(source: { id: string; label?: string }, t: Translate): string {
  const key = SOURCE_LABEL_KEYS[source.id]
  return source.label ?? (key ? t(key) : source.id)
}

// Where the capture issue's "go there" leads.
//
// It used to be the dashboard, always — which is where the issue list is
// drawn, so from there the link went nowhere. Then it was the failing source's
// own settings when exactly one source failed, and the dashboard again when
// two did: the worse the situation, the less the screen offered.
//
// A partial verdict means one or more sources tried and failed, and the place
// to act is the capture sources page, where every source but the two core ones
// has a row, landed on by `data-source-id`. That mechanism lands on one row, so
// with several failures it is the first in the snapshot's order that has a row
// there; the snapshot does not grade one failure above another, so this is
// order, not severity. Only that row is landed on: the page does not mark the
// other failing rows, which the dashboard's capture card lists.
// The two core sources are configured on their own pages and have no row on
// the capture sources page: they are the answer only when nothing else is
// failing. A dark verdict names no source and stays on the dashboard, whose
// capture card shows the whole picture.

interface CaptureReading {
  verdict: 'healthy' | 'partial' | 'dark'
  sources: ReadonlyArray<{ id: string; state: string; label?: string; stalled?: boolean }>
  managedHttpProxy?: { state: string } | null
}

function failingSources(h: CaptureReading, includeStalled = false): Array<{ id: string; label?: string }> {
  const failing: Array<{ id: string; label?: string }> = h.sources.filter((s) => s.state === 'error' || (includeStalled && s.stalled))
  // A proxy that could not start is HTTP capture failing, whatever its row says.
  if (h.managedHttpProxy?.state === 'failed' && !failing.some((s) => s.id === 'mitmproxy')) {
    failing.push(h.sources.find((s) => s.id === 'mitmproxy') ?? { id: 'mitmproxy' })
  }
  return failing
}

export function dashboardCaptureFailure(h: CaptureReading, t: Translate): string {
  const sources = failingSources(h, true).map((s) => captureSourceLabel(s, t)).join(t('statusBar.captureSourceSeparator'))
  return sources ? t('statusBar.captureFailedSources', { sources }) : t('statusBar.captureFailed')
}

/** The two core sources are configured on their own Settings pages; every
 *  other source has a row on the capture sources page. */
const CORE_SOURCES: ReadonlySet<string> = new Set(['terminal', 'mitmproxy'])

function sourceTarget(id: string): string {
  if (id === 'terminal') return settingsTarget('hooks')
  if (id === 'mitmproxy') return settingsTarget('browser')
  return settingsTarget('captureControl', { source: id })
}

export function captureIssueView(h: CaptureReading): string {
  if (h.verdict !== 'partial') return 'dashboard'
  const failing = failingSources(h).map((s) => s.id)
  if (failing.length === 0) return 'dashboard'
  return sourceTarget(failing.find((id) => !CORE_SOURCES.has(id)) ?? failing[0])
}
