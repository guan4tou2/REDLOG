// C3.2(a) PR B2a, #315 "what the IPC gate does not cover": the main-side
// paths a view must not reach, read from src/main/index.ts (it is the app's
// entry and does not load in a unit test). What these mean at run time is
// checked by e2e/packaged-smoke.spec.ts on the installed build: the API
// serves no project, the identity file is absent, a deny channel answers
// view-read-only, and the live project records the gap.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { IPC_VIEW_POLICY } from '../src/main/ipc/view-policy'

const ROOT = path.resolve(__dirname, '..')
const index = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8')

/** The body of a top-level function in index.ts, up to the next one. */
function body(name: string): string {
  const start = index.search(new RegExp(`^function ${name}\\(`, 'm'))
  expect(start, `function ${name} in index.ts`).toBeGreaterThan(-1)
  const rest = index.slice(start + 1)
  const next = rest.search(/^(?:async )?function |^\/\*\*|^\/\/ ---/m)
  return rest.slice(0, next < 0 ? undefined : next)
}

describe('a bundle view in main', () => {
  it('the gate\'s mode is the view session\'s', () => {
    expect(index).toMatch(/mode: \(\) => \(inBundleView\(\) \? 'view' : 'live'\)/)
  })

  it.each(['toggleRecording', 'triggerBookmark'])('%s does nothing in a view (tray, global shortcut, HUD)', (name) => {
    const text = body(name)
    const guard = text.indexOf('if (inBundleView()) return')
    expect(guard, `${name} starts with the view guard`).toBeGreaterThan(-1)
    // The guard comes before any action: the pause, the held frame, the send.
    for (const action of ['eventBus.pause', 'eventBus.resume', 'screenshotAgent.holdFrame', "send(mainWindow, 'shortcut:marker'"]) {
      const at = text.indexOf(action)
      if (at >= 0) expect(at, `${action} after the guard`).toBeGreaterThan(guard)
    }
  })

  it('the quick-shot shortcut takes no screenshot in a view', () => {
    const at = index.indexOf('globalShortcut.register(QUICK_SHOT_ACCELERATOR')
    const handler = index.slice(at, index.indexOf('captureNow', at))
    expect(handler).toContain('if (inBundleView())')
  })

  it('the tray shows no HUD in a view', () => {
    expect(index).toMatch(/createTray\(mainWindow, \(\) => \(inBundleView\(\) \? null : overlayWindow\)/)
  })

  it('redlog-screenshot:// asks the view\'s resolver before any project folder', () => {
    const at = index.indexOf("protocol.handle('redlog-screenshot'")
    const handler = index.slice(at, index.indexOf('screenshotRequestFile(req.url', at))
    expect(handler).toContain('await viewScreenshotResponse(req.url, (sha) => files ? files.read(sha, VIEW_SCREENSHOT_MAX_BYTES)')
  })

  it('startReadOnlyProject starts nothing that captures, serves the API, spools or loads plugins', () => {
    const text = body('startReadOnlyProject')
    for (const starter of [
      'startProjectResources', 'onApiProjectOpen', 'writeSpoolIdentity', 'writeActiveIdentity', 'writeContainerIdentity',
      'startSpoolDrain', 'drainSpoolOnce', 'startAnchorLoop', 'startNtpLoop', 'startOpsecMonitor', 'initPlugins', 'loadPlugins',
      'configureFileWatcher', 'configureProcessMonitor', 'configureConnectionMonitor', 'configureAgentTailer', 'configurePowershellTranscript',
      'managedHttpProxy', 'screenshotAgent', 'resumeTerminalRecordings', 'initDB', 'saveConfig', 'prepareOpenConfig'
    ]) expect(text, starter).not.toContain(starter)
    expect(text).toContain('openArchivedProjectDB(')
  })

  it('a view opens with the config RedLog makes, not one read from its folder', () => {
    expect(index).toMatch(/startView: \(meta, dir, _id, opened\) => \{ startReadOnlyProject\(meta, dir, \{\}, viewConfig\(opened\.engagementId\), opened\.files\) \}/)
    // The view's files reach the database session, which every content reader asks.
    expect(body('startReadOnlyProject')).toContain('openArchivedProjectDB(projectDir, config.engagement.id, { ...options, viewFiles: files })')
    expect(body('startReadOnlyProject')).toMatch(/const config = made \?\? prepareReadOnlyConfig\(projectDir\)/)
  })

  it('opening a project, or project:close, from a view closes the view first', () => {
    expect(body('startProject')).toMatch(/if \(bundleView\?\.current\(\)\) bundleView\.close\(\)[\s\S]*isProjectArchived\(projectDir\)/)
    expect(index).toMatch(/stopProject: \(\) => \{ if \(bundleView\?\.current\(\)\) bundleView\.close\(\); else stopProject\(\) \}/)
  })

  it('the HUD does not show in a view: overlay:toggle is denied, as the tray\'s item is disabled', () => {
    expect(IPC_VIEW_POLICY['overlay:toggle']).toBe('deny')
  })

  it('reapplyOpenConfig reads no config in a view', () => {
    const text = body('reapplyOpenConfig')
    const guard = text.indexOf('if (inBundleView()) return')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(text.indexOf('loadConfig('))
  })

  it('a view that does not open opens the live project again, through startProject', () => {
    expect(index).toMatch(/reopenLive: \(meta\) => \{ startProject\(\{ \.\.\.meta \}\) \}/)
  })

  it('the open, close and mark channels are classified, and the renderer cannot reach them yet (PR B2c)', () => {
    expect(IPC_VIEW_POLICY['bundleView:open']).toBe('deny')
    for (const ch of ['bundleView:close', 'bundleView:withheld', 'bundleView:inexact'] as const) expect(IPC_VIEW_POLICY[ch], ch).toBe('allow')
    for (const file of ['src/preload/index.ts', 'src/preload/api-contract.ts']) {
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
      for (const ch of ['bundleView:open', 'bundleView:close', 'bundleView:withheld', 'bundleView:inexact']) expect(text, file).not.toContain(ch)
    }
  })
})
