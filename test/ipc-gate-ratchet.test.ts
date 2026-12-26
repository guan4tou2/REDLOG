// #315 gap 3: src/main/ipc/gate.ts is the only way to register an IPC channel.
//
// Read from the TypeScript AST of every file under src/ (comments are not
// nodes, so a mention in prose is not a violation). Outside gate.ts it fails on:
//
//   ipcMain         the identifier anywhere (an import, `as` rename, re-export,
//                   `electron.ipcMain` through a namespace, default or dynamic
//                   import), or the string 'ipcMain' (`require('electron')['ipcMain']`);
//   electron/main   the module name, in any import, require or re-export;
//   .ipc            a property `ipc` read off anything (webContents.ipc,
//                   senderFrame.ipc), as a property access, an element access
//                   or a destructured name (`const { ipc } = win.webContents`);
//   ipc-message     the string, so no `webContents.on('ipc-message' | 'ipc-message-sync')`;
//   the factories   gateMainIpc and createGatedIpc, outside index.ts: one gate,
//                   built once, with the mode index.ts gives it;
//   IpcMain         `type IpcMain` in a file that registers channels;
//   the name        a parameter or variable of type GatedIpc not named `ipc`,
//                   so test/ipc-view-policy.test.ts's literal scan reads it.
//
// Each rule is shown able to fail on the review's twelve bypass shapes and on
// one synthetic source per rule.
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import ts from 'typescript'

const ROOT = path.join(__dirname, '..')
const GATE = 'src/main/ipc/gate.ts'
const INDEX = 'src/main/index.ts'
const FACTORIES = new Set(['gateMainIpc', 'createGatedIpc'])

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

function isGatedIpcType(t: ts.TypeNode | undefined): boolean {
  if (!t) return false
  if (ts.isTypeReferenceNode(t)) {
    const name = t.typeName.getText()
    if (name === 'GatedIpc') return true
    // Pick<GatedIpc, 'handle'> and the like.
    return (t.typeArguments ?? []).some(isGatedIpcType)
  }
  return false
}

function violations(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: string[] = []
  const at = (n: ts.Node, what: string): void => {
    const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf))
    out.push(`${file}:${line + 1}: ${what}`)
  }
  let registers = false
  const ipcMainTypeImports: ts.Node[] = []

  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) {
      if (n.text === 'ipcMain') at(n, 'ipcMain outside gate.ts')
      if (n.text === 'IpcMain' && ts.isImportSpecifier(n.parent)) ipcMainTypeImports.push(n)
      if (FACTORIES.has(n.text) && file !== INDEX) at(n, `${n.text} outside index.ts: there is one gate`)
      // `.ipc` as a property read, and `{ ipc }` / `{ ipc: x }` destructured.
      if (n.text === 'ipc') {
        const p = n.parent
        if (ts.isPropertyAccessExpression(p) && p.name === n) at(n, '.ipc read off an object (per-frame IPC)')
        if (ts.isBindingElement(p) && (p.propertyName ? p.propertyName === n : p.name === n) && ts.isObjectBindingPattern(p.parent)) at(n, '{ ipc } destructured (per-frame IPC)')
      }
    }
    if (ts.isStringLiteralLike(n)) {
      if (n.text === 'ipcMain') at(n, "'ipcMain' as a string")
      if (n.text === 'electron/main') at(n, "'electron/main' module")
      if (/^ipc-message/.test(n.text)) at(n, `'${n.text}' event`)
      if (n.text === 'ipc' && ts.isElementAccessExpression(n.parent)) at(n, "['ipc'] read off an object (per-frame IPC)")
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression
      const first = n.arguments[0]
      const named = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : ''
      if (first && ts.isStringLiteralLike(first) && ['handle', 'handleOnce', 'on', 'once'].includes(named) && /^\w+:\w/.test(first.text)) registers = true
      if (named === 'handle' && n.arguments[1] && ts.isStringLiteralLike(n.arguments[1])) registers = true
    }
    if (ts.isParameter(n) && isGatedIpcType(n.type) && n.name.getText(sf) !== 'ipc') at(n, 'a GatedIpc parameter must be named ipc')
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer)
      && ts.isIdentifier(n.initializer.expression) && FACTORIES.has(n.initializer.expression.text) && n.name.getText(sf) !== 'ipc') {
      at(n, 'the gate must be held in a variable named ipc')
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  if (registers) for (const n of ipcMainTypeImports) at(n, 'registers channels and imports type IpcMain')
  return out
}

describe('the IPC gate ratchet (#315 gap 3)', () => {
  it('only gate.ts reaches Electron\'s ipcMain or per-frame IPC; only index.ts builds the gate', () => {
    const found: string[] = []
    for (const abs of walk(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, abs).split(path.sep).join('/')
      if (rel === GATE) continue
      found.push(...violations(rel, fs.readFileSync(abs, 'utf8')))
    }
    expect(found, 'register through the GatedIpc index.ts passes in (src/main/ipc/gate.ts)').toEqual([])
  })

  it('gate.ts holds ipcMain, and index.ts builds the gate exactly once', () => {
    const gate = fs.readFileSync(path.join(ROOT, GATE), 'utf8')
    expect(gate).toMatch(/import \{ ipcMain,[^}]*\} from 'electron'/)
    const index = fs.readFileSync(path.join(ROOT, INDEX), 'utf8')
    expect([...index.matchAll(/\bgateMainIpc\(/g)]).toHaveLength(1)
    expect(index).not.toMatch(/\bcreateGatedIpc\(/)
  })

  // The security review's twelve bypass shapes (#358). Each must fail.
  const BYPASSES: Record<string, string> = {
    'webContents ipc-message': "win.webContents.on('ipc-message', (_e, ch) => run(ch))",
    'destructured ipc': 'const { ipc } = win.webContents\nipc.handle(\'a:b\', f)',
    'frame ipc addListener': "e.senderFrame.ipc.addListener('a:b', f)",
    'frame ipc prependListener': "e.senderFrame.ipc.prependListener('a:b', f)",
    'ipcMain as m': "import { ipcMain as m } from 'electron'\nm.handle('a:b', f)",
    'namespace import': "import * as electron from 'electron'\nelectron.ipcMain.handle('a:b', f)",
    'default import': "import electron from 'electron'\nelectron.ipcMain.on('a:b', f)",
    'electron/main': "import { app } from 'electron/main'",
    'require element access': "require('electron')['ipcMain'].handle('a:b', f)",
    're-export': "export { ipcMain } from 'electron'",
    'dynamic import': "const { app: _a, ...rest } = await import('electron')\n;(await import('electron')).ipcMain.handle('a:b', f)",
    'second gate': "import { gateMainIpc } from './ipc/gate'\nconst ipc = gateMainIpc({ mode: () => 'live' })"
  }
  for (const [name, src] of Object.entries(BYPASSES)) {
    it(`refuses the bypass: ${name}`, () => {
      expect(violations('src/main/x.ts', src).length, src).toBeGreaterThan(0)
    })
  }

  it('the other rules can fail too', () => {
    expect(violations('src/main/x.ts', "frame['ipc'].on('a:b', f)")).not.toEqual([])
    expect(violations('src/main/x.ts', "const { ipc: frameIpc } = frame")).not.toEqual([])
    expect(violations('src/main/x.ts', "const { ipcMain: m } = require('electron')")).not.toEqual([])
    expect(violations('src/main/x.ts', "wc.on('ipc-message-sync', f)")).not.toEqual([])
    expect(violations('src/main/x.ts', "import { createGatedIpc } from './ipc/gate'")).not.toEqual([])
    expect(violations('src/main/x.ts', "import type { IpcMain } from 'electron'\nexport function r(ipc: GatedIpc) { ipc.handle('a:b', f) }")).not.toEqual([])
    expect(violations('src/main/x.ts', "export function r(bus: GatedIpc) { bus.handle('a:b', f) }")).not.toEqual([])
    expect(violations('src/main/x.ts', "export function r(bus: Pick<GatedIpc, 'handle'>) {}")).not.toEqual([])
    expect(violations('src/main/index.ts', "const gate = gateMainIpc({ mode: () => 'live' })")).not.toEqual([])
  })

  it('what it allows', () => {
    // A type import in a file that registers nothing; prose in a comment; the
    // gate built in index.ts under its name; the register parameter named ipc.
    expect(violations('src/main/x.ts', "import type { IpcMain } from 'electron'\nexport type X = IpcMain")).toEqual([])
    expect(violations('src/main/x.ts', "// ipcMain.handle('a:b') and webContents.ipc\nexport const y = 1")).toEqual([])
    expect(violations('src/main/index.ts', "import { gateMainIpc } from './ipc/gate'\nconst ipc = gateMainIpc({ mode: () => 'live' })")).toEqual([])
    expect(violations('src/main/x.ts', "export function r(ipc: GatedIpc) { ipc.handle('a:b', f) }")).toEqual([])
  })
})
