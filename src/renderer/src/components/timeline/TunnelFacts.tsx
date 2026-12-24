import type { RedLogEvent } from '../../../../core/db/event-types'
import { safeDisplay } from '../../lib/evidenceText'
import { tunnelOfRow } from '../../lib/timelineTunnels'
import { tunnelName, tunnelSpanText } from '../../lib/tunnelText'

/** #176: the tunnels a shell row's command line opens, as written, and when
 *  the command ran. Nothing for a row that opens none. */
export function TunnelFacts({ event, t }: {
  event: RedLogEvent
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element | null {
  const tunnel = tunnelOfRow(event)
  if (!tunnel) return null
  const span = tunnelSpanText(tunnel, t)
  return (
    <section data-testid="detail-tunnel" className="mt-2.5">
      <h3 className="text-xs text-redlog-text-faint">{t('timeline.tunnel.heading')}</h3>
      {tunnel.facts.map((fact, i) => {
        const rows: Array<[string, string]> = [
          [t('timeline.tunnel.written'), fact.spec],
          ...(fact.listen !== null ? [[t('timeline.tunnel.listen'), fact.listen] as [string, string]] : []),
          ...(fact.target !== null ? [[t('timeline.tunnel.target'), fact.target] as [string, string]] : []),
          ...(fact.via !== null ? [[t('timeline.tunnel.via'), fact.via] as [string, string]] : [])
        ]
        return (
          <dl key={i} data-testid="detail-tunnel-fact" className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
            <dt className="text-redlog-text-faint">{t('timeline.tunnel.tool')}</dt>
            <dd className="text-redlog-text text-right">{tunnelName(fact, t)}</dd>
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-redlog-text-faint">{label}</dt>
                <dd className="font-mono text-redlog-text-dim text-right truncate" title={safeDisplay(value)}>{safeDisplay(value)}</dd>
              </div>
            ))}
          </dl>
        )
      })}
      <p data-testid="detail-tunnel-span" className="mt-1 text-xs text-redlog-text-dim whitespace-pre-line tabular-nums">{span}</p>
    </section>
  )
}
