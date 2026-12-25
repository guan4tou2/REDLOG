import { useEffect, useRef } from 'react'
import { FieldGroup, NumberField, ListField, type ConfigState } from './SettingsShared'
import { OptionalSourceRow } from './OptionalSourceRow'
import ExternalCaptureGroup from './ExternalCaptureGroup'
import { CaptureTierOverview } from './CaptureTierOverview'
import type { CaptureSourcePage } from '../../../../core/capture-tiers'
import { SourceLastSeen } from './SourceLastSeen'
import { useCaptureHealth } from '../../lib/useCaptureHealth'
import { holdSourceRow, landOnSourceRow, SOURCE_ROW } from '../../lib/sourceRow'
import { connectionPollMs } from '../../../../core/connection-table'
import type { CaptureSourceInfo } from '../../../../preload/api-contract'

/** Which health row speaks for an optional source. The health ids are the
 *  source names the capture runtime uses; the keys are the config's. */
const SOURCE_HEALTH_ID = {
  fileWatcher: 'file-watcher',
  processMonitor: 'process-monitor',
  connectionMonitor: 'connection-monitor'
} as const

export default function CaptureControlPage({
  config, setConfig, t, onOpenPlugins, onOpenPage, focusSource, onFocusHandled
}: {
  config: ConfigState
  setConfig: (c: ConfigState) => void
  t: (key: string, vars?: Record<string, string | number>) => string
  onOpenPlugins?: () => void
  /** Opens another capture page, for a tier source whose switch is there. */
  onOpenPage?: (page: CaptureSourcePage) => void
  /** The capture health id of the row to land on (#590): `screenshot`, a
   *  host monitor or an external hook. An AI tool's row is on its own
   *  page, and Settings sends a link to one there. */
  focusSource?: string | null
  onFocusHandled?: () => void
}): JSX.Element {
  // The same snapshot the dashboard's capture card reads. Every source row on
  // this page says when it last delivered, so the operator does not have to
  // leave the page to learn whether a source is feeding the record.
  const captureSignature = JSON.stringify([config.optionalCapture ?? {}, config.screenshot ?? {}])
  const { health } = useCaptureHealth(5_000, captureSignature)
  const healthOf = (id: string): CaptureSourceInfo | undefined =>
    health?.sources.find(s => s.id === id)
  // A row is found by its `data-source-id`; the external list reads its state
  // before it draws, so the row may not exist yet.
  // The hold outlives the request: reporting the landing clears `focusSource`,
  // and the groups above the row may still be on their way.
  const endHold = useRef<(() => void) | null>(null)
  useEffect(() => () => endHold.current?.(), [])
  useEffect(() => {
    if (!focusSource) return
    const land = (): boolean => {
      const row = document.querySelector<HTMLElement>(`[data-source-id="${focusSource}"]`)
      if (!row) return false
      landOnSourceRow(row)
      endHold.current?.()
      endHold.current = holdSourceRow(row, document.querySelector<HTMLElement>('[data-testid="settings-content"]') ?? document.body)
      onFocusHandled?.()
      return true
    }
    if (land()) return
    const observer = new MutationObserver(() => { if (land()) observer.disconnect() })
    observer.observe(document.querySelector('[data-testid="settings-content"]') ?? document.body, { childList: true, subtree: true })
    // A row that is not drawn must not hold the request.
    const giveUp = setTimeout(() => { observer.disconnect(); onFocusHandled?.() }, 4_000)
    return () => { observer.disconnect(); clearTimeout(giveUp) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSource])
  return (
    <>
      {/* C2.2: what to turn on first, in three tiers. Describes only. */}
      <CaptureTierOverview
        t={t}
        onOpenPage={(page) => onOpenPage?.(page)}
        onLandRow={(rowId) => landOnSourceRow(document.querySelector<HTMLElement>(`[data-source-id="${rowId}"]`))}
      />
      {/* What is left once the shell, HTTP and the AI tools have pages of
          their own: sources that are off unless asked for. Most to least
          likely to be turned on. Each host monitor is one switch for this
          project, with its tuning beneath while it is on; screenshot quality
          is the last of this project's own settings; the tools the operator
          starts by hand are commands to run on this machine, and their list
          grows, so nothing sits below them (#138 S2). */}
      <OptionalSourceRow
        source="fileWatcher" sourceId={SOURCE_HEALTH_ID.fileWatcher} title={t('settings.fileWatcherGroup')}
        hint={t('settings.fileWatcherEnableHint')}
        health={healthOf(SOURCE_HEALTH_ID.fileWatcher)}
        config={config} setConfig={setConfig} t={t}
      >
        <ListField
          label={t('settings.fileWatcherPaths')}
          items={config.fileWatcher?.watchPaths ?? []}
          onChange={(items) => setConfig({ ...config, fileWatcher: { ...config.fileWatcher, watchPaths: items } })}
          placeholder={t('settings.fileWatcherPathsPlaceholder')}
        />
        <ListField
          label={t('settings.fileWatcherIgnore')}
          items={config.fileWatcher?.ignorePatterns ?? []}
          onChange={(items) => setConfig({ ...config, fileWatcher: { ...config.fileWatcher, ignorePatterns: items } })}
          placeholder={t('settings.fileWatcherIgnorePlaceholder')}
        />
      </OptionalSourceRow>

      <OptionalSourceRow
        source="processMonitor" sourceId={SOURCE_HEALTH_ID.processMonitor} title={t('settings.processMonitorGroup')}
        health={healthOf(SOURCE_HEALTH_ID.processMonitor)}
        config={config} setConfig={setConfig} t={t}
      >
        <ListField
          label={t('settings.processMonitorIgnore')}
          items={config.processMonitor?.ignoreCommands ?? []}
          onChange={(items) => setConfig({ ...config, processMonitor: { ...config.processMonitor, ignoreCommands: items } })}
          placeholder={t('settings.processMonitorIgnorePlaceholder')}
        />
        <p className="text-xs text-redlog-text-faint">{t('settings.processMonitorIgnoreHint')}</p>
      </OptionalSourceRow>

      {/* The blind spot, stated where the operator turns it on — not
          only in a system event they might scroll past. */}
      <OptionalSourceRow
        source="connectionMonitor" sourceId={SOURCE_HEALTH_ID.connectionMonitor} title={t('settings.connectionMonitorGroup')}
        hint={t('settings.connectionMonitorEnableHint')} warn={t('settings.connectionMonitorSynNote', { seconds: connectionPollMs(config.connectionMonitor?.pollMs) / 1000 })}
        health={healthOf(SOURCE_HEALTH_ID.connectionMonitor)}
        config={config} setConfig={setConfig} t={t}
      />

      <div data-source-id="screenshot" tabIndex={-1} className={SOURCE_ROW}>
      <FieldGroup title={t('settings.screenshotGroup')}>
        {/* Ruling 7 (2026-11-12): no timed capture and no capture when a
            command ends. Screenshots are taken when the operator asks; the
            quality below is the one setting those use. Nothing is supposed to
            be arriving on its own, so "nothing received yet" is not said. */}
        <SourceLastSeen source={healthOf('screenshot')} active={false} t={t} />
        <NumberField
          label={t('settings.jpegQuality')}
          value={config.screenshot?.quality ?? 85}
          min={1}
          max={100}
          onCommit={(n) => setConfig({ ...config, screenshot: { ...config.screenshot, quality: n } })}
          invalid={t('settings.numberInvalidRange', { min: 1, max: 100 })}
          pending={t('settings.numberPending')}
        />
      </FieldGroup>
      </div>

      {/* The one block on this page that is not per project: what
          the operator wires up on the machine itself. It sits here rather
          than on the Plugins page because the question it answers -- "is
          anything actually recording" -- is this page's question, and because
          what ships with RedLog is not a plugin. */}
      <div data-source-id="external" tabIndex={-1} className={`empty:hidden ${SOURCE_ROW}`}>
        <ExternalCaptureGroup t={t} onOpenPlugins={onOpenPlugins} />
      </div>
    </>
  )
}
