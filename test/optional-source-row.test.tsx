// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { OptionalSourceRow } from '../src/renderer/src/components/settings/OptionalSourceRow'
import type { ConfigState } from '../src/renderer/src/components/settings/SettingsShared'

// One switch per optional capture source (#138 S1). The row is the switch,
// its tuning shows while it is on, and no plugin is asked whether the switch
// may be offered.
const t = (k: string): string => k
const cfg = (optionalCapture: ConfigState['optionalCapture'], rest: Record<string, unknown> = {}) =>
  ({ ...rest, optionalCapture } as unknown as ConfigState)

describe('OptionalSourceRow', () => {
  const list = vi.fn(async () => [])
  beforeEach(() => { list.mockClear(); Object.assign(window, { redlog: { plugins: { list, setEnabled: vi.fn() } } }) })
  afterEach(() => cleanup())

  it('is one switch labelled with the source, off until the project turns it on', () => {
    for (const config of [cfg(undefined), cfg({}), cfg({ fileWatcher: false })]) {
      render(<OptionalSourceRow source="fileWatcher" title="File watcher" config={config} setConfig={() => {}} t={t}><p>tuning</p></OptionalSourceRow>)
      const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
      expect(boxes).toHaveLength(1)
      expect(boxes[0]).toBe(screen.getByLabelText('File watcher'))
      expect(boxes[0].checked).toBe(false)
      expect(screen.queryByText('tuning')).toBeNull()
      cleanup()
    }
  })

  it('writes its own switch and leaves the other sources as they were', () => {
    const seen: ConfigState[] = []
    const before = cfg({ processMonitor: true, connectionMonitor: false }, { fileWatcher: { watchPaths: ['/srv'] } })
    render(<OptionalSourceRow source="fileWatcher" title="File watcher" config={before} setConfig={(c) => seen.push(c)} t={t} />)
    fireEvent.click(screen.getByTestId('optional-source-fileWatcher'))
    expect(seen).toHaveLength(1)
    expect(seen[0].optionalCapture).toEqual({ processMonitor: true, connectionMonitor: false, fileWatcher: true })
    expect(seen[0].fileWatcher).toEqual({ watchPaths: ['/srv'] })
    expect(seen[0]).not.toHaveProperty('packs')
    expect(seen[0]).not.toHaveProperty('packMembers')
  })

  it('shows its tuning only while it is on, and turns off with one click', () => {
    const seen: ConfigState[] = []
    render(
      <OptionalSourceRow source="processMonitor" title="Processes" config={cfg({ processMonitor: true })} setConfig={(c) => seen.push(c)} t={t}>
        <p>process tuning</p>
      </OptionalSourceRow>
    )
    expect((screen.getByTestId('optional-source-processMonitor') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('process tuning')).toBeTruthy()
    fireEvent.click(screen.getByTestId('optional-source-processMonitor'))
    expect(seen.at(-1)!.optionalCapture).toEqual({ processMonitor: false })
  })

  it('keeps the hint and the warning of a source that is off', () => {
    render(
      <OptionalSourceRow source="connectionMonitor" title="Connections" hint="what it records" warn="misses SYN scans"
        config={cfg({ connectionMonitor: false })} setConfig={() => {}} t={t}>
        <p>connection tuning</p>
      </OptionalSourceRow>
    )
    // Tuning for something that is not running would be controls for nothing;
    // what turning it on costs is said before it is turned on.
    expect(screen.queryByText('connection tuning')).toBeNull()
    expect(screen.getByText('what it records')).toBeTruthy()
    expect(screen.getByText('misses SYN scans')).toBeTruthy()
  })

  it('says when the source last delivered, from the health row it is given', () => {
    const health = { id: 'file-watcher', state: 'ready', lastEventAt: null, enabled: true } as CaptureSourceInfo
    const { rerender } = render(<OptionalSourceRow source="fileWatcher" sourceId="file-watcher" title="File watcher" health={health} config={cfg({ fileWatcher: true })} setConfig={() => {}} t={t} />)
    expect(screen.getByTestId('source-last-file-watcher').textContent).toBe('settings.source.neverReceived')
    // Off and never delivered: nothing was supposed to arrive, so nothing is said.
    rerender(<OptionalSourceRow source="fileWatcher" sourceId="file-watcher" title="File watcher" health={health} config={cfg({ fileWatcher: false })} setConfig={() => {}} t={t} />)
    expect(screen.queryByTestId('source-last-file-watcher')).toBeNull()
    expect(document.querySelector('[data-source-id="file-watcher"]')).toBeTruthy()
  })

  it('offers the switch without asking for the plugin list, and has no restore or plugins control', () => {
    // The pack layer read the plugin list first and replaced the switch with
    // "integration disabled" when its plugin was off. No plugin gates a source now.
    render(<OptionalSourceRow source="powershellTranscript" title="Windows terminal output" config={cfg({})} setConfig={() => {}} t={t} />)
    expect(screen.getByTestId('optional-source-powershellTranscript')).toBeTruthy()
    expect(list).not.toHaveBeenCalled()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })
})
