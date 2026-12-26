// #315 gap 3: src/main/ipc/gate.ts is the only way to register an IPC channel.
//
// Fails on any of these in src/ outside gate.ts:
//   - a value import of `ipcMain` from 'electron';
//   - a call to ipcMain.handle / .on / .once / .handleOnce;
//   - `webContents.ipc`, or `.ipc.handle` / `.ipc.on` / `.ipc.once` (Electron's
//     per-frame IPC, which bypasses ipcMain);
//   - a `type IpcMain` import in a file that registers channels.
// Each check is also shown able to fail on a synthetic source.
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

const ROOT = path.join(__dirname, '..')
const GATE = 'src/main/ipc/gate.ts'

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|mts|js|mjs|cjs)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}

/** The electron import clauses of a source, values and types. */
function electronImports(src: string): Array<{ typeOnly: boolean; names: string[] }> {
  return [...src.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]electron['"]/g)].map((m) => ({
    typeOnly: !!m[1],
    names: m[2].split(',').map((s) => s.trim()).filter(Boolean)
  }))
}

const REGISTERS = /\bipc(?:Main)?\.(?:handle|handleOnce|on|once)\(\s*'|(?<![.\w])handle\(\s*ipc\s*,/

function violations(file: string, raw: string): string[] {
  const src = stripComments(raw)
  const out: string[] = []
  for (const clause of electronImports(src)) {
    for (const name of clause.names) {
      const typeName = clause.typeOnly || name.startsWith('type ')
      const bare = name.replace(/^type\s+/, '').split(/\s+as\s+/)[0]
      if (bare === 'ipcMain' && !typeName) out.push(`${file}: imports ipcMain from electron`)
      if (bare === 'IpcMain' && REGISTERS.test(src)) out.push(`${file}: registers channels and imports type IpcMain`)
    }
  }
  if (/require\(\s*['"]electron['"]\s*\)\.ipcMain|\{[^}]*\bipcMain\b[^}]*\}\s*=\s*require\(\s*['"]electron['"]\s*\)/.test(src)) out.push(`${file}: requires ipcMain`)
  if (/\bipcMain\.(?:handle|handleOnce|on|once)\(/.test(src)) out.push(`${file}: calls ipcMain directly`)
  if (/\bwebContents\.ipc\b|\.ipc\.(?:handle|handleOnce|on|once)\(/.test(src)) out.push(`${file}: uses per-frame webContents.ipc`)
  return out
}

describe('the IPC gate ratchet (#315 gap 3)', () => {
  it('only gate.ts reaches Electron\'s ipcMain', () => {
    const found: string[] = []
    for (const abs of walk(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, abs).split(path.sep).join('/')
      if (rel === GATE) continue
      found.push(...violations(rel, fs.readFileSync(abs, 'utf8')))
    }
    expect(found, 'register through the GatedIpc index.ts passes in (src/main/ipc/gate.ts)').toEqual([])
  })

  it('gate.ts itself does hold it', () => {
    const src = stripComments(fs.readFileSync(path.join(ROOT, GATE), 'utf8'))
    expect(electronImports(src).some((c) => !c.typeOnly && c.names.includes('ipcMain'))).toBe(true)
  })

  it('each check can fail', () => {
    expect(violations('x.ts', "import { app, ipcMain } from 'electron'")).toHaveLength(1)
    expect(violations('x.ts', "import { ipcMain as m } from 'electron'")).toHaveLength(1)
    expect(violations('x.ts', "const { ipcMain } = require('electron')")).toHaveLength(1)
    expect(violations('x.ts', "ipcMain.on('a:b', f)")).toHaveLength(1)
    expect(violations('x.ts', "ipcMain.handleOnce('a:b', f)")).toHaveLength(1)
    expect(violations('x.ts', 'win.webContents.ipc.handle(\'a:b\', f)')).toHaveLength(1)
    expect(violations('x.ts', "frame.ipc.on('a:b', f)")).toHaveLength(1)
    expect(violations('x.ts', "import type { IpcMain } from 'electron'\nipc.handle('a:b', f)")).toHaveLength(1)
    expect(violations('x.ts', "import { type IpcMain } from 'electron'\nhandle(ipc, 'a:b', o, f)")).toHaveLength(1)
    // Not violations: a type import in a file that registers nothing, and a
    // mention inside a comment.
    expect(violations('x.ts', "import type { IpcMain } from 'electron'\nexport type X = IpcMain")).toEqual([])
    expect(violations('x.ts', '// ipcMain.handle(\'a:b\')')).toEqual([])
  })
})
