// #315 gap 3: ipc/first-sight.ts records what a webContents held when
// Electron created it, ahead of any other web-contents-created listener.
import { describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

const { app } = vi.hoisted(() => {
  const { EventEmitter } = require('node:events') as typeof import('node:events')
  const app = new EventEmitter()
  app.on('web-contents-created', () => {}) // a listener registered before first-sight.ts loads
  return { app }
})
vi.mock('electron', () => ({ app, ipcMain: {}, webContents: {} }))

import { EventEmitter } from 'node:events'
import { firstSight } from '../src/main/ipc/first-sight'

describe('first sight of a webContents', () => {
  it('runs before every other web-contents-created listener and records what Electron attached', () => {
    // A hook that, like a dependency's, attaches a listener when a contents is created.
    app.on('web-contents-created', (_e: unknown, wc: EventEmitter) => { wc.on('ipc-message', () => {}) })
    const wc = new EventEmitter()
    const own = (): void => {}
    wc.on('-run-dialog', own) // Electron's _init
    app.emit('web-contents-created', {}, wc)
    const seen = firstSight.of(wc)!
    expect([...seen.get('-run-dialog')!]).toEqual([own])
    expect(seen.has('ipc-message')).toBe(false) // the hook ran after first sight
    expect(wc.listenerCount('ipc-message')).toBe(1)
    expect(firstSight.of(new EventEmitter())).toBeUndefined()
  })

  it('index.ts imports it before any other app module, right after sqlite-uri-env', () => {
    const index = fs.readFileSync(path.join(__dirname, '../src/main/index.ts'), 'utf8')
    const imports = index.split('\n').filter((l) => /^import /.test(l))
    expect(imports.slice(0, 2)).toEqual(["import '../core/db/sqlite-uri-env'", "import { firstSight } from './ipc/first-sight'"])
  })
})
