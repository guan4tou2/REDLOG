// #176: the words for a tunnel, shared by the Timeline's interval title and
// the Inspector, so the two say the same thing.

import type { TunnelFact, TunnelKind } from '../../../core/tunnel-command'
import type { TunnelInterval } from './timelineTunnels'
import { safeDisplay } from './evidenceText'
import { formatDateTime, formatElapsedMs } from './time'

type Translate = (key: string, vars?: Record<string, string | number>) => string

export const TUNNEL_KIND_KEY: Record<TunnelKind, string> = {
  local: 'timeline.tunnel.kind.local',
  remote: 'timeline.tunnel.kind.remote',
  dynamic: 'timeline.tunnel.kind.dynamic',
  'remote-dynamic': 'timeline.tunnel.kind.remoteDynamic',
  server: 'timeline.tunnel.kind.server',
  agent: 'timeline.tunnel.kind.agent',
  proxy: 'timeline.tunnel.kind.proxy',
  listen: 'timeline.tunnel.kind.listen',
  relay: 'timeline.tunnel.kind.relay',
  routes: 'timeline.tunnel.kind.routes'
}

/** `ssh local forward`: the tool's own name, then what it does. */
export const tunnelName = (fact: TunnelFact, t: Translate): string => `${fact.tool} ${t(TUNNEL_KIND_KEY[fact.kind])}`

/** When the command ran, and what is known of its end. */
export function tunnelSpanText(tunnel: Pick<TunnelInterval, 'startTs' | 'endTs' | 'end'>, t: Translate): string {
  const start = tunnel.startTs === null ? null : formatDateTime(tunnel.startTs, { seconds: true })
  if (tunnel.end === 'returned' && tunnel.endTs !== null) {
    const end = formatDateTime(tunnel.endTs, { seconds: true })
    if (start === null) return t('timeline.tunnel.returnedAt', { end })
    return t('timeline.tunnel.ran', { start, end, duration: formatElapsedMs(Math.max(0, tunnel.endTs - tunnel.startTs!)) })
  }
  const note = tunnel.end === 'background' ? t('timeline.tunnel.endBackground') : t('timeline.tunnel.endNotRecorded')
  return start === null ? note : `${t('timeline.tunnel.startedAt', { start })}\n${note}`
}

/** The lines a command interval's title adds for its tunnels. */
export function tunnelTitleLines(tunnel: TunnelInterval, t: Translate): string[] {
  return [
    ...tunnel.facts.map((f) => t('timeline.tunnel.titleLine', { name: tunnelName(f, t), spec: safeDisplay(f.spec) })),
    tunnel.end === 'returned' ? t('timeline.tunnel.endReturned') : tunnel.end === 'background' ? t('timeline.tunnel.endBackground') : t('timeline.tunnel.endNotRecorded')
  ]
}
