import { describe, it, expect, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import {
  configureFileWatcher,
  stopFileWatcher,
  _getWatcherStateForTests
} from '../src/main/services/file-watcher'
import { initDB, closeDB } from '../src/core/db/index'
import { ensurePrimaryOperator, generateToken } from '../src/core/db/operators'
import { queryEvents } from '../src/core/db/events'
import { ingestEvent, _resetIngest } from '../src/core/ingest'

// ─────────────────────────────────────────────────────────────────────────────
// Unit tests for the file-watcher lifecycle. We don't want to spin up a real
// chokidar watcher in tests (it needs fs events + engagement/operator ids
// tied to a real DB), so these focus on the state machine: enabled/disabled,
// path handling, restart semantics.
//
// Full end-to-end coverage would be an e2e test against a real project db.
// ─────────────────────────────────────────────────────────────────────────────

describe('file-watcher / lifecycle', () => {
  afterEach(() => stopFileWatcher())

  it('starts disabled by default', () => {
    const s = _getWatcherStateForTests()
    expect(s.enabled).toBe(false)
    expect(s.watching).toBe(false)
  })

  it('no-ops when enabled with empty watchPaths', () => {
    configureFileWatcher({
      enabled: true, watchPaths: [], ignorePatterns: [],
      identity: { projectId: 'p1', engagementId: 'e1', operatorId: 'op1' }
    })
    const s = _getWatcherStateForTests()
    expect(s.enabled).toBe(true)
    expect(s.watching).toBe(false)  // nothing to watch — silent no-op
  })

  it('no-ops when enabled with no engagement id (config error)', () => {
    configureFileWatcher({
      enabled: true, watchPaths: ['/tmp'],
      identity: { projectId: 'p1', engagementId: '', operatorId: 'op1' }
    })
    const s = _getWatcherStateForTests()
    expect(s.watching).toBe(false)  // safety: no attribution → don't watch
  })

  it('starts a watcher when enabled + paths + attribution are all present', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-fw-'))
    try {
      await configureFileWatcher({
        enabled: true, watchPaths: [tmp],
        identity: { projectId: 'p1', engagementId: 'e1', operatorId: 'op1' }
      })
      const s = _getWatcherStateForTests()
      expect(s.watching).toBe(true)
      expect(s.watchPaths).toEqual([tmp])
    } finally {
      stopFileWatcher()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('flipping enabled off stops the watcher', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-fw-'))
    try {
      await configureFileWatcher({
        enabled: true, watchPaths: [tmp],
        identity: { projectId: 'p1', engagementId: 'e1', operatorId: 'op1' }
      })
      expect(_getWatcherStateForTests().watching).toBe(true)
      await configureFileWatcher({ enabled: false })
      expect(_getWatcherStateForTests().watching).toBe(false)
    } finally {
      stopFileWatcher()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

// chokidar reads no globs since 4.0, so the watcher does the matching itself.
// A real watcher, because the mocked ones never see a pattern being applied.
describe('file-watcher / patterns', () => {
  it('records only what a watch pattern matches, and nothing an ignore pattern does', async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-fw-db-'))
    const watchedDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-fw-glob-')))
    // A plain path whose name holds what a matcher would read as syntax.
    const plainDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-fw (x86) a+b ')))
    try {
      initDB(projectDir)
      const operatorId = ensurePrimaryOperator('fw-op', 'File watcher', generateToken()).id
      fs.mkdirSync(path.join(watchedDir, '.cache', 'node_modules'), { recursive: true })
      fs.mkdirSync(path.join(watchedDir, 'loot'))
      await configureFileWatcher({
        enabled: true, watchPaths: [path.join(watchedDir, '**', '*.pdf'), plainDir],
        ignorePatterns: ['**/skipped/**'],
        identity: { projectId: 'fw-project', engagementId: 'fw-engagement', operatorId }
      })
      // A failed start is silent in the product; say it here, or the test
      // below fails with an empty list and no reason.
      expect(_getWatcherStateForTests().watching).toBe(true)
      fs.mkdirSync(path.join(watchedDir, 'skipped'))
      const write = (round: number): void => {
        fs.writeFileSync(path.join(watchedDir, 'notes.txt'), `not a pdf ${round}`)
        fs.writeFileSync(path.join(watchedDir, 'skipped', 'a.pdf'), `ignored by the setting ${round}`)
        fs.writeFileSync(path.join(watchedDir, '.cache', 'node_modules', 'b.pdf'), `ignored by default, under a hidden folder ${round}`)
        fs.writeFileSync(path.join(plainDir, 'anything.txt'), `a plain path is watched whole ${round}`)
        // Written last: once it is recorded, the ones above had their chance.
        fs.writeFileSync(path.join(watchedDir, 'loot', 'report.pdf'), `matches ${round}`)
      }

      const wanted = [path.join(plainDir, 'anything.txt'), path.join(watchedDir, 'loot', 'report.pdf')].sort()
      const recorded = (): string[] => [...new Set(queryEvents({ agentType: 'file_transfer', limit: 50 })
        .map((event) => String(event.data.path)))].sort()
      // The operating system can drop the notification for a write made the
      // moment a watch opens, and nothing follows it. So write again every
      // 1.5 s — longer than the 500 ms the watcher waits for a file to settle.
      const deadline = Date.now() + 10_000
      for (let tick = 0; !wanted.every((p) => recorded().includes(p)) && Date.now() < deadline; tick++) {
        if (tick % 30 === 0) write(tick / 30)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await new Promise((resolve) => setTimeout(resolve, 700))
      expect(recorded()).toEqual(wanted)
    } finally {
      stopFileWatcher()
      _resetIngest()
      try { closeDB() } catch { /* already closed */ }
      fs.rmSync(projectDir, { recursive: true, force: true })
      fs.rmSync(watchedDir, { recursive: true, force: true })
      fs.rmSync(plainDir, { recursive: true, force: true })
    }
  }, 15_000)
})

describe('file-watcher / command correlation integration', () => {
  it('records a delayed file notification as a candidate, not a cause', async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-fw-db-'))
    const watchedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-fw-watch-'))
    try {
      initDB(projectDir)
      const operatorId = ensurePrimaryOperator('fw-op', 'File watcher', generateToken()).id
      const commandData = {
        command: 'nmap -oA result 10.0.0.8', terminalId: 'fw-terminal', pid: 818,
        cwd: watchedDir
      }
      const command = ingestEvent('shell', { subtype: 'command_start', ...commandData }, {
        engagementId: 'fw-engagement', operatorId
      })!
      ingestEvent('shell', { subtype: 'command_end', ...commandData }, {
        engagementId: 'fw-engagement', operatorId
      })
      await configureFileWatcher({
        enabled: true, watchPaths: [watchedDir],
        identity: { projectId: 'fw-project', engagementId: 'fw-engagement', operatorId }
      })
      fs.writeFileSync(path.join(watchedDir, 'result.xml'), '<nmaprun/>')

      let fileEvent: ReturnType<typeof queryEvents>[number] | undefined
      // A loaded CI host can delay the native notification even after chokidar
      // is ready. The product correlates against mtime, so waiting here does
      // not widen the two-second evidence window.
      const deadline = Date.now() + 10_000
      while (!fileEvent && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        fileEvent = queryEvents({ agentType: 'file_transfer', limit: 20 })
          .find((event) => event.data.path === path.join(watchedDir, 'result.xml'))
      }
      expect(fileEvent).toBeDefined()
      expect(fileEvent!.data._causes).toBeUndefined()
      expect(fileEvent!.data.related_commands).toEqual([{
        event_id: command.id, method: 'cwd-near-command-end', state: 'recent'
      }])
    } finally {
      stopFileWatcher()
      _resetIngest()
      try { closeDB() } catch { /* already closed */ }
      fs.rmSync(projectDir, { recursive: true, force: true })
      fs.rmSync(watchedDir, { recursive: true, force: true })
    }
  }, 15_000)
})
