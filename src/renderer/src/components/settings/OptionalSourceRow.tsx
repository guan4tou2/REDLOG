import type { ReactNode } from 'react'
import type { ConfigState } from './SettingsShared'
import { SourceLastSeen } from './SourceLastSeen'
import { CheckRow } from './CheckRow'
import { SOURCE_ROW } from '../../lib/sourceRow'
import { isOptionalCaptureOn, type OptionalCaptureSource } from '../../../../core/optional-capture'
import type { CaptureSourceInfo } from '../../../../preload/api-contract'

/** One optional capture source: its switch, then its tuning while it is on.
 *
 *  One switch per source (#138 S1). The switch is the row, labelled with the
 *  source's own name, and writes `optionalCapture.<source>` — the same field
 *  the capture runtime reads (isOptionalCaptureOn). */
export function OptionalSourceRow({
  source, sourceId, title, hint, warn, config, setConfig, t, health, children
}: {
  source: OptionalCaptureSource
  /** The capture health id a link lands on this row by (#590). */
  sourceId?: string
  title: string
  hint?: string
  /** Shown in amber under the hint: what turning this one on costs. */
  warn?: string
  /** The health row for this source, when the snapshot has one. */
  health?: CaptureSourceInfo
  config: ConfigState
  setConfig: (c: ConfigState) => void
  t: (key: string, vars?: Record<string, string | number>) => string
  children?: ReactNode
}): JSX.Element {
  const on = isOptionalCaptureOn(config, source)
  return (
    <div className={SOURCE_ROW} tabIndex={-1} data-source-id={sourceId}>
      <CheckRow
        checked={on}
        onChange={(next) => setConfig({
          ...config,
          optionalCapture: { ...config.optionalCapture, [source]: next }
        })}
        inputTestId={`optional-source-${source}`}
        label={title}
      />
      {/* Under the label, not under the box: the lines below belong to the
          switch above them. */}
      <div className="space-y-2 pl-6">
        {hint && <p className="text-xs text-redlog-text-faint">{hint}</p>}
        {/* When it last delivered. The switch says what was asked for; this says
            what arrived. */}
        <SourceLastSeen source={health} active={on} t={t} />
        {warn && <p className="text-xs text-redlog-warn/80">{warn}</p>}
        {/* Tuning for a source that is off would be controls for something that
            is not running. */}
        {on && children}
      </div>
    </div>
  )
}
