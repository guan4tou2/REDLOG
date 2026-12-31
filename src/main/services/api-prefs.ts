import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_API_PREFS, mergeApiPrefs, type ApiPrefs } from '../../core/api-prefs'
import { mkdirPrivate } from '../../core/private-fs'

// The local API's settings, machine-wide (src/core/api-prefs.ts says why). One
// JSON file beside hud-prefs.json. Reading never throws: a missing or broken
// file is the defaults, so the API always starts. The uninstaller leaves it,
// with everything else the operator chose.

const FILE = 'api-prefs.json'

export function readApiPrefs(dir: string): ApiPrefs {
  try {
    return mergeApiPrefs(JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf-8')))
  } catch {
    return { ...DEFAULT_API_PREFS }
  }
}

export function writeApiPrefs(dir: string, prefs: ApiPrefs): void {
  mkdirPrivate(dir)
  const file = path.join(dir, FILE)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ port: prefs.port }, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}
