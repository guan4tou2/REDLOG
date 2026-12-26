// C3.2(a), #315 revision 3, gap 1: the staging copy refuses a FIFO. Its own
// file because making one starts a child process (mkfifo), which puts the
// file on the test:native track.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { stageBundleFolder } from '../src/core/bundle-import/stage'
import { IMPORT_LIMITS } from '../src/core/bundle-import/limits'
import { ImportRefused } from '../src/core/bundle-import/refusal'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-import-fifo-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

it.runIf(process.platform !== 'win32')('a FIFO in the bundle: not-a-file, and the copy never opens it', () => {
  const src = path.join(root, 'bundle')
  fs.mkdirSync(src)
  fs.writeFileSync(path.join(src, 'manifest.json'), '{}')
  execFileSync('mkfifo', [path.join(src, 'pipe')])
  let caught: unknown
  // An open of the FIFO would block here; the refusal comes from lstat first.
  try { stageBundleFolder(src, path.join(root, 'staging'), IMPORT_LIMITS, null) } catch (e) { caught = e }
  expect(caught).toBeInstanceOf(ImportRefused)
  expect([(caught as ImportRefused).stage, (caught as ImportRefused).reason]).toEqual(['stage', 'not-a-file'])
  expect((caught as ImportRefused).detail).toContain('pipe')
})
