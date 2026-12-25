// UI v2 (docs/UIUX-STANDARD.md §28.1): the top bar is one 44px row with the
// project, the three views, the omnibar, the recording status, mark, export
// and settings. The capture browser, the screenshot, the HUD switch and the
// terminal moved into the recording status popover; the file verb stays a
// palette action and a button on its own page.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string): string => readFileSync(join(__dirname, '..', p), 'utf8')
const bar = src('src/renderer/src/components/shell/TopBar.tsx')
const popover = src('src/renderer/src/components/shell/RecordingStatus.tsx')

describe('the top bar (UI v2)', () => {
  it('carries the project, the views, the omnibar, the recording status, mark, export and settings', () => {
    for (const part of ['<ProjectMenu', '<IpStatus', '<ViewTabs', 'data-testid="omnibar"', '<RecordingStatus', 'data-testid="titlebar-mark"', '<ExportMenu', 'data-view-btn="settings"']) expect(bar, part).toContain(part)
    for (const gone of ['titlebar-screenshot', 'titlebar-add-file', '<LaunchBrowserButton']) expect(bar, gone).not.toContain(gone)
  })

  it('is one 44px row: nothing in it wraps', () => {
    expect(bar).not.toContain('flex-wrap')
    expect(bar).toContain('h-11')
  })

  it('keeps the capture actions in the recording status popover', () => {
    for (const part of ['<LaunchBrowserButton', 'captureScreenshotWithFeedback', 'overlay.toggle()', 'openTerminalDrawer', 'data-view-btn="dashboard"']) expect(popover, part).toContain(part)
  })

  it('leaves each evidence verb a way in', () => {
    const palette = src('src/renderer/src/components/CommandPalette.tsx')
    for (const id of ['action:marker', 'action:screenshot', 'action:addArtifact']) expect(palette, id).toContain(`id: '${id}'`)
    expect(src('src/renderer/src/App.tsx')).toContain("addEventListener('redlog:open-marker'")
    expect(src('src/renderer/src/components/EvidencePage.tsx')).toContain('data-testid="evidence-add-file"')
  })
})
