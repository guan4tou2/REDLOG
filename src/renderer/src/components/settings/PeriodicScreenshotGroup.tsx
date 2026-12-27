// C3.4 (UI v2 §13.3; owner ruling 2026-12-25 §3): the periodic screenshots
// controls, mounted by CaptureControlPage, which Settings section 3 shows as
// its `captureControl` group. No IPC and no store of its own: the page hands
// it the config block, the setter and the capture-health status.
import { CheckRow } from './CheckRow'
import { Button } from '../Button'
import type { CaptureSourceInfo } from '../../../../preload/api-contract'

type Periodic = { enabled: boolean; intervalSec: number; diffThreshold: number; maxBytes?: number }
type Status = NonNullable<CaptureSourceInfo['periodic']>

const GIB = 1024 * 1024 * 1024
/** `screenshot.periodic` when the file has none: off (owner ruling 2026-12-25
 *  §3), and a 1 GiB budget for the unpicked frames (C3.4; main applies the
 *  same default when the key is absent). */
export const PERIODIC_DEFAULT: Required<Periodic> = { enabled: false, intervalSec: 60, diffThreshold: 5, maxBytes: GIB }

/** The state line's key: one of six states, and a reason where one applies. */
function stateKey(status: Status | undefined, enabled: boolean, readOnly: boolean): string | null {
  if (readOnly) return 'settings.screenshot.periodic.state.unavailable.read-only'
  if (!status) return enabled ? null : 'settings.screenshot.periodic.state.off'
  if (status.state === 'unavailable' || status.state === 'suspended') return `settings.screenshot.periodic.state.${status.state}.${status.reason ?? 'unknown'}`
  return `settings.screenshot.periodic.state.${status.state}`
}

export function PeriodicScreenshotGroup({ value, onChange, status, readOnly, t }: {
  value: Periodic | undefined
  /** The whole next block; the page writes it to `screenshot.periodic`. */
  onChange: (next: Periodic) => void
  status?: Status
  /** An archived project or an imported bundle (§10.2): shown, not run. */
  readOnly: boolean
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  const periodic = { ...PERIODIC_DEFAULT, ...value }
  // The budget is written only once the operator picks one: until then the
  // default applies, wherever it is set.
  const { maxBytes: _shown, ...rest } = periodic
  const written = value?.maxBytes !== undefined ? periodic : rest
  const set = (change: Partial<Periodic>): void => onChange({ ...written, ...change })
  const key = stateKey(status, periodic.enabled, readOnly)
  const skipped = status?.skippedUnchanged ?? 0
  const choice = (label: string, options: Array<{ v: number; label: string }>, current: number, pick: (v: number) => void): JSX.Element => (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((opt) => (
        <Button size="compact" level="quiet" key={opt.v} aria-pressed={current === opt.v} disabled={readOnly}
          onClick={() => pick(opt.v)}>{opt.label}</Button>
      ))}
    </div>
  )
  return (
    <div data-periodic-group className="space-y-2">
      <CheckRow
        checked={periodic.enabled}
        label={t('settings.screenshot.periodic.enable')}
        disabled={readOnly}
        onChange={(on) => set({ enabled: on })}
      />
      {/* One line, always the same height: the state never moves the controls. */}
      <p role="status" data-periodic-state={readOnly ? 'unavailable' : status?.state ?? (periodic.enabled ? 'pending' : 'off')} className="min-h-4 pl-6 text-xs text-redlog-text-dim">
        {key ? t(key) : ''}
        {key && status?.state === 'running' && skipped > 0 ? ` ${t('settings.screenshot.periodic.skipped', { n: skipped })}` : ''}
      </p>
      {periodic.enabled && (
        <div className="space-y-2 pl-6">
          <p className="text-xs text-redlog-text-dim">{t('settings.screenshot.periodic.notExported')}</p>
          <p className="text-xs text-redlog-text-dim">{t('settings.screenshot.periodic.notMasked')}</p>
          {choice(t('settings.screenshot.periodic.intervalLabel'), [
            { v: 30, label: t('settings.screenshot.periodic.interval.30s') },
            { v: 60, label: t('settings.screenshot.periodic.interval.60s') },
            { v: 300, label: t('settings.screenshot.periodic.interval.5m') }
          ], periodic.intervalSec, (v) => set({ intervalSec: v }))}
          {choice(t('settings.screenshot.periodic.diffLabel'), [
            { v: 0, label: t('settings.screenshot.periodic.diff.off') },
            { v: 5, label: t('settings.screenshot.periodic.diff.standard') },
            { v: 12, label: t('settings.screenshot.periodic.diff.major') }
          ], periodic.diffThreshold, (v) => set({ diffThreshold: v }))}
          {choice(t('settings.screenshot.periodic.budgetLabel'), [
            { v: GIB / 2, label: t('settings.screenshot.periodic.budget.500mb') },
            { v: GIB, label: t('settings.screenshot.periodic.budget.1gb') },
            { v: 5 * GIB, label: t('settings.screenshot.periodic.budget.5gb') },
            { v: 0, label: t('settings.screenshot.periodic.budget.unbounded') }
          ], periodic.maxBytes, (v) => set({ maxBytes: v }))}
          <p className="text-xs text-redlog-text-dim">{t('settings.screenshot.periodic.budgetHelp')}</p>
        </div>
      )}
    </div>
  )
}
