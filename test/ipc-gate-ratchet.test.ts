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
//   ipc events      the webContents events that see renderer traffic, as a
//                   string or built from pieces (`'ipc-' + 'message'`, a
//                   template, a computed tail): Electron's internal
//                   `-ipc-message`, `-ipc-message-sync`, `-ipc-invoke` and
//                   `-ipc-ports`, the public `ipc-message` and `ipc-message-sync`,
//                   and `console-message`;
//   the factories   gateMainIpc and createGatedIpc, outside index.ts: one gate,
//                   built once, with the mode index.ts gives it;
//   IpcMain         `type IpcMain` in a file that registers channels;
//   the name        a parameter or variable of type GatedIpc not named `ipc`,
//                   so test/ipc-view-policy.test.ts's literal scan reads it;
//   GatedIpc        the type spelled anywhere but an unrenamed import and the
//                   type of a parameter named `ipc` (directly or in Pick<>), so
//                   no alias, interface or renamed import can carry it under
//                   another name;
//   message ports   MessageChannelMain and MessagePortMain, a second channel
//                   from the renderer that the gate cannot see;
//   console-message the event, which carries renderer text into main;
//   protocols       `handle` on a protocol object for any scheme but the
//                   allowlisted ones, and every deprecated
//                   register*/intercept*Protocol. A protocol object is found by
//                   binding, not by its name: `protocol` imported from
//                   electron under any name, `.protocol` off anything
//                   (`session.defaultSession.protocol`, `electron.protocol`),
//                   and any variable or destructured name bound from those;
//   computed access an element access with a non-literal key on anything bound
//                   from 'electron' (`electron[name]`, `require('electron')[k]`,
//                   `(await import('electron'))[k]`): the name it reads cannot
//                   be checked here. gate.ts's runtime audit is the backstop.
//
// What it cannot see: a `require` or `import()` of a module name built at run
// time, `eval` and `new Function`, `module.createRequire`, and anything a
// dependency does. gate.ts's runtime audit (listeners by identity on ipcMain
// and every webContents event, per-frame ipc, handled schemes) is the backstop
// for those.
//
// Scanned: every .ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts under src/, the
// optional agent adapters (optional-plugins/*/adapter.ts) and the bundled
// plugins under plugins/.
//
// Each rule is shown able to fail on the reviews' bypass shapes and on one
// synthetic source per rule.
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import ts from 'typescript'

const ROOT = path.join(__dirname, '..')
const GATE = 'src/main/ipc/gate.ts'
const INDEX = 'src/main/index.ts'
const FACTORIES = new Set(['gateMainIpc', 'createGatedIpc'])
/** The custom schemes main may serve, each from one file. */
const PROTOCOL_ALLOWLIST: Record<string, string> = { 'redlog-screenshot': INDEX }
const PROTOCOL_DEPRECATED = /^(register|intercept)(File|Buffer|String|Http|Stream)Protocol$/
const MESSAGE_PORTS = new Set(['MessageChannelMain', 'MessagePortMain'])

/** A webContents event that sees renderer traffic, as a whole literal. */
const RENDERER_EVENT = /^(-ipc-(message|message-sync|invoke|ports)|ipc-message(-sync)?|console-message)$/
/** The same, built from pieces: `\0` stands for a part not known here. */
const RENDERER_EVENT_BUILT = [
  /^-?ipc-?\0/, // 'ipc-' + x, '-ipc' + x, `ipc${x}`
  /^-?ipc-(message|invoke|ports)/,
  /^console-?(\0|message)/,
  /^\0-?(ipc-)?(message|message-sync|invoke|ports)$/ // x + '-message', x + 'ipc-invoke'
]

/** The text of a string built by `+` or a template, with `\0` for each part
 *  not a literal; null when it is not a string expression. */
function folded(e: ts.Expression): string | null {
  const x = unwrap(e)
  if (ts.isStringLiteralLike(x)) return x.text
  if (ts.isTemplateExpression(x)) return x.head.text + x.templateSpans.map((s) => '\0' + s.literal.text).join('')
  if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = folded(x.left)
    const r = folded(x.right)
    if (l === null && r === null) return null
    return (l ?? '\0') + (r ?? '\0')
  }
  return null
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** Every file the ratchet reads, repo-relative. */
function scanned(): string[] {
  const files = walk(path.join(ROOT, 'src'))
  const optional = path.join(ROOT, 'optional-plugins')
  for (const d of fs.existsSync(optional) ? fs.readdirSync(optional) : []) {
    const adapter = path.join(optional, d, 'adapter.ts')
    if (fs.existsSync(adapter)) files.push(adapter)
  }
  const plugins = path.join(ROOT, 'plugins')
  if (fs.existsSync(plugins)) files.push(...walk(plugins))
  return files.map((abs) => path.relative(ROOT, abs).split(path.sep).join('/'))
}

function unwrap(e: ts.Expression): ts.Expression {
  let x = e
  while (ts.isParenthesizedExpression(x) || ts.isAwaitExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x)) x = x.expression
  return x
}

/** `require('electron')`, `import('electron')`, or a module name for one. */
function isElectronModuleCall(e: ts.Expression): boolean {
  const x = unwrap(e)
  if (!ts.isCallExpression(x) || !x.arguments[0] || !ts.isStringLiteralLike(x.arguments[0])) return false
  const isRequire = ts.isIdentifier(x.expression) && x.expression.text === 'require'
  const isImport = x.expression.kind === ts.SyntaxKind.ImportKeyword
  return (isRequire || isImport) && /^electron(\/|$)/.test(x.arguments[0].text)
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

/** Text a file must hold, somewhere, for any rule here to find something in
 *  it: each rule reads a name or a string that contains one of these words,
 *  in any case. A file with none of them, and no escape that could spell one
 *  (`\u0069pcMain`, `'\x69pcMain'`, an octal escape, a line continuation, a
 *  JSX entity), is not parsed. This is what keeps the scan inside its time on
 *  a loaded runner: about a quarter of src/ is skipped unparsed. */
const MAY_VIOLATE = /ipc|electron|protocol|message|console|invoke|ports|\\[ux0-7\r\n\u2028\u2029]|&#/i

/** The node kinds each pass reads; every other node is only walked through. */
const COLLECTED = new Set([ts.SyntaxKind.ImportDeclaration, ts.SyntaxKind.ImportEqualsDeclaration, ts.SyntaxKind.VariableDeclaration])
const VISITED = new Set([
  ts.SyntaxKind.Identifier, ts.SyntaxKind.PrivateIdentifier, ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateExpression, ts.SyntaxKind.BinaryExpression, ts.SyntaxKind.VariableDeclaration, ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.ElementAccessExpression, ts.SyntaxKind.Parameter
])

function violations(file: string, source: string): string[] {
  if (!MAY_VIOLATE.test(source)) return []
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
    /x$/.test(file) ? (file.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.TSX) : /\.[mc]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS)
  const out: string[] = []
  const at = (n: ts.Node, what: string): void => {
    const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf))
    out.push(`${file}:${line + 1}: ${what}`)
  }
  let registers = false
  const ipcMainTypeImports: ts.Node[] = []
  // Local names bound from 'electron', for the computed-access rule.
  const electronNames = new Set<string>()
  // Local names bound to a protocol object. The name `protocol` itself is one
  // too, bound or not: the aliases are found from there by binding.
  const protocolNames = new Set<string>(['protocol'])
  /** A protocol object: a protocol binding, or `.protocol` / `['protocol']` off anything. */
  const isProtocol = (e: ts.Expression): boolean => {
    const x = unwrap(e)
    if (ts.isIdentifier(x)) return protocolNames.has(x.text)
    if (ts.isPropertyAccessExpression(x)) return x.name.text === 'protocol'
    if (ts.isElementAccessExpression(x)) return ts.isStringLiteralLike(x.argumentExpression) && x.argumentExpression.text === 'protocol'
    return false
  }
  const bindNames = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) electronNames.add(name.text)
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bindNames(el.name)
  }
  const collect = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && /^electron(\/|$)/.test(n.moduleSpecifier.text) && n.importClause) {
      const c = n.importClause
      if (c.name) electronNames.add(c.name.text)
      if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) electronNames.add(c.namedBindings.name.text)
      if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const el of c.namedBindings.elements) electronNames.add(el.name.text)
    }
    if (ts.isImportEqualsDeclaration(n)) electronNames.add(n.name.text)
    if (ts.isVariableDeclaration(n) && n.initializer && isElectronModuleCall(n.initializer)) bindNames(n.name)
    // protocol, by binding: `import { protocol as p }`, `const { protocol: p } = require('electron')`.
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && /^electron(\/|$)/.test(n.moduleSpecifier.text)) {
      const b = n.importClause?.namedBindings
      if (b && ts.isNamedImports(b)) for (const el of b.elements) if ((el.propertyName ?? el.name).text === 'protocol') protocolNames.add(el.name.text)
    }
  }
  // One walk: the nodes each pass reads, in source order. The passes below
  // then read these lists, not the whole tree again.
  const collected: ts.Node[] = []
  const visited: ts.Node[] = []
  const declarations: ts.VariableDeclaration[] = []
  const gather = (n: ts.Node): void => {
    if (COLLECTED.has(n.kind)) collected.push(n)
    if (VISITED.has(n.kind)) visited.push(n)
    if (n.kind === ts.SyntaxKind.VariableDeclaration) declarations.push(n as ts.VariableDeclaration)
    ts.forEachChild(n, gather)
  }
  gather(sf)
  for (const n of collected) collect(n)
  // Variables bound from a protocol object, to a fixed point:
  // `const p = session.defaultSession.protocol`, `const { protocol: p } = x`, `const q = p`.
  for (let grew = true; grew;) {
    grew = false
    for (const n of declarations) {
      if (n.initializer) {
        const add = (name: string): void => { if (!protocolNames.has(name)) { protocolNames.add(name); grew = true } }
        if (ts.isIdentifier(n.name) && isProtocol(n.initializer)) add(n.name.text)
        if (ts.isObjectBindingPattern(n.name)) {
          for (const el of n.name.elements) {
            const key = el.propertyName ?? el.name
            if (ts.isIdentifier(key) && key.text === 'protocol' && ts.isIdentifier(el.name)) add(el.name.text)
          }
        }
      }
    }
  }
  /** Whether an expression reads from an Electron binding: the binding, a
   *  property chain off one, or the module call itself. */
  const fromElectron = (e: ts.Expression): boolean => {
    let x = unwrap(e)
    for (;;) {
      if (isElectronModuleCall(x)) return true
      if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isCallExpression(x)) x = unwrap(x.expression)
      else break
    }
    return ts.isIdentifier(x) && electronNames.has(x.text)
  }
  /** The GatedIpc type is allowed only as the type of a parameter named ipc. */
  const gatedIpcAllowedAt = (ref: ts.Node): boolean => {
    let t: ts.Node = ref.parent // the TypeReference
    while (t.parent && (ts.isTypeReferenceNode(t.parent) || ts.isTypeReferenceNode(t))) {
      if (ts.isParameter(t.parent)) break
      t = t.parent
    }
    return ts.isParameter(t.parent) && t.parent.type === t && t.parent.name.getText(sf) === 'ipc'
  }

  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) {
      if (n.text === 'ipcMain') at(n, 'ipcMain outside gate.ts')
      if (n.text === 'IpcMain' && ts.isImportSpecifier(n.parent)) ipcMainTypeImports.push(n)
      if (FACTORIES.has(n.text) && file !== INDEX) at(n, `${n.text} outside index.ts: there is one gate`)
      if (MESSAGE_PORTS.has(n.text)) at(n, `${n.text}: a message port is a channel the gate cannot see`)
      if (n.text === 'GatedIpc') {
        const p = n.parent
        const plainImport = ts.isImportSpecifier(p) && !p.propertyName
        const typeRef = ts.isTypeReferenceNode(p) && p.typeName === n
        if (!plainImport && !(typeRef && gatedIpcAllowedAt(n))) at(n, 'GatedIpc spelled outside a plain import or the type of a parameter named ipc')
      }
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
      if (RENDERER_EVENT.test(n.text)) at(n, `'${n.text}' event`)
      if (MESSAGE_PORTS.has(n.text)) at(n, `'${n.text}' as a string`)
      if (n.text === 'ipc' && ts.isElementAccessExpression(n.parent)) at(n, "['ipc'] read off an object (per-frame IPC)")
    }
    // A renderer-traffic event name built from pieces; only the outermost `+`
    // or template is read, so one name is one finding.
    if ((ts.isTemplateExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken))
      && !(ts.isBinaryExpression(n.parent) && n.parent.operatorToken.kind === ts.SyntaxKind.PlusToken)) {
      const text = folded(n as ts.Expression)
      if (text !== null && (RENDERER_EVENT.test(text) || RENDERER_EVENT_BUILT.some((r) => r.test(text)))) {
        at(n, `a renderer-traffic event name built from pieces (${JSON.stringify(text.replace(/\0/g, '…'))})`)
      }
    }
    // `const { handle } = protocol`: the method taken off a protocol object.
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isObjectBindingPattern(n.name) && isProtocol(n.initializer)) {
      for (const el of n.name.elements) {
        const key = el.propertyName ?? el.name
        if (ts.isIdentifier(key) && (key.text === 'handle' || PROTOCOL_DEPRECATED.test(key.text))) at(el, `${key.text} destructured off a protocol object`)
      }
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression
      const first = n.arguments[0]
      const named = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : ''
      if (first && ts.isStringLiteralLike(first) && ['handle', 'handleOnce', 'on', 'once'].includes(named) && /^\w+:\w/.test(first.text)) registers = true
      if (named === 'handle' && n.arguments[1] && ts.isStringLiteralLike(n.arguments[1])) registers = true
      // protocol.handle / session.protocol.handle, and the deprecated APIs.
      if (ts.isPropertyAccessExpression(callee)) {
        const onProtocol = isProtocol(callee.expression)
        if (onProtocol && PROTOCOL_DEPRECATED.test(named)) at(n, `protocol.${named}: use protocol.handle on an allowlisted scheme`)
        if (onProtocol && named === 'handle') {
          const scheme = first && ts.isStringLiteralLike(first) ? first.text : null
          if (scheme === null || PROTOCOL_ALLOWLIST[scheme] !== file) at(n, `protocol.handle(${scheme === null ? 'a computed scheme' : `'${scheme}'`}) is not allowlisted for ${file}`)
        }
      }
    }
    if (ts.isElementAccessExpression(n)) {
      const key = n.argumentExpression
      const literal = ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)
      if (!literal && fromElectron(n.expression)) at(n, 'a computed key on an Electron binding')
      if (isProtocol(n.expression) && (!literal || (ts.isStringLiteralLike(key) && (key.text === 'handle' || PROTOCOL_DEPRECATED.test(key.text))))) {
        at(n, `protocol[${literal ? `'${(key as ts.StringLiteral).text}'` : 'a computed key'}]`)
      }
    }
    if (ts.isParameter(n) && isGatedIpcType(n.type) && n.name.getText(sf) !== 'ipc') at(n, 'a GatedIpc parameter must be named ipc')
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer)
      && ts.isIdentifier(n.initializer.expression) && FACTORIES.has(n.initializer.expression.text) && n.name.getText(sf) !== 'ipc') {
      at(n, 'the gate must be held in a variable named ipc')
    }
  }
  for (const n of visited) visit(n)
  if (registers) for (const n of ipcMainTypeImports) at(n, 'registers channels and imports type IpcMain')
  return out
}

describe('the IPC gate ratchet (#315 gap 3)', () => {
  it('only gate.ts reaches Electron\'s ipcMain or per-frame IPC; only index.ts builds the gate', () => {
    const found: string[] = []
    for (const rel of scanned()) {
      if (rel === GATE) continue
      found.push(...violations(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8')))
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
  // The re-review's shapes (follow-up to #358). Each must fail.
  const MORE_BYPASSES: Record<string, string> = {
    'MessageChannelMain': "import { MessageChannelMain } from 'electron'\nconst { port1 } = new MessageChannelMain()",
    'MessagePortMain type': "import type { MessagePortMain } from 'electron'\nexport function f(p: MessagePortMain) { p.on('message', g) }",
    'postMessage port transfer': "win.webContents.postMessage('a:b', null, [new electron.MessageChannelMain().port2])",
    'console-message': "win.webContents.on('console-message', (_e, _l, text) => run(text))",
    'protocol.handle other scheme': "protocol.handle('redlog-eval', (req) => run(req.url))",
    'session.protocol.handle': "session.defaultSession.protocol.handle('redlog-screenshot', h)",
    'protocol.handle computed scheme': "protocol.handle(scheme, h)",
    'deprecated registerFileProtocol': "protocol.registerFileProtocol('x', h)",
    'deprecated interceptHttpProtocol': "session.defaultSession.protocol.interceptHttpProtocol('https', h)",
    'protocol element access': "protocol['handle']('x', h)",
    'electron[name] namespace': "import * as electron from 'electron'\nconst m = electron[name]",
    'electron[name] default': "import electron from 'electron'\nelectron['ipc' + 'Main'].on('a:b', f)",
    'binding[name]': "import { app } from 'electron'\napp[key]()",
    'require(electron)[k]': "const k = 'ipc' + 'Main'\nrequire('electron')[k].handle('a:b', f)",
    'const e = require(electron); e[k]': "const e = require('electron')\ne[k].handle('a:b', f)",
    'dynamic import [k]': "const m = (await import('electron'))[k]",
    'destructured require [k]': "const { webContents } = require('electron')\nwebContents.getAllWebContents()[0][k]",
    'GatedIpc type alias': "import type { GatedIpc } from './gate'\ntype G = GatedIpc\nexport function r(bus: G) { bus.handle('a:b', f) }",
    'GatedIpc renamed import': "import type { GatedIpc as G } from './gate'\nexport function r(bus: G) { bus.handle('a:b', f) }",
    'GatedIpc interface extends': "interface Bus extends GatedIpc {}\nexport function r(bus: Bus) {}",
    'GatedIpc variable': "let bus: GatedIpc = ipc\nbus.handle('a:b', f)",
    'GatedIpc re-export': "export type { GatedIpc as Bus } from './gate'"
  }
  // The second follow-up's shapes (#315, after #384). Each must fail.
  const IPC_EVENT_BYPASSES: Record<string, string> = {
    "'-ipc-message'": "wc.on('-ipc-message', f)",
    "'-ipc-message-sync'": "wc.on('-ipc-message-sync', f)",
    "'-ipc-invoke'": "wc.prependListener('-ipc-invoke', f)",
    "'-ipc-ports'": "wc.on('-ipc-ports', f)",
    "'ipc-' + 'message'": "wc.on('ipc-' + 'message', f)",
    "'-ipc-' + kind": "wc.on('-ipc-' + kind, f)",
    'template ipc-${x}': "wc.on(`ipc-${kind}`, f)",
    'template -ipc-invoke': 'wc.on(`-ipc-invoke`, f)',
    "'console-' + 'message'": "wc.on('console-' + 'message', f)",
    "'console' + sep + 'message'": "wc.on('console' + '-' + 'message', f)",
    "prefix + '-message'": "wc.on(dash + 'ipc' + '-message', f)",
    "x + 'ipc-invoke'": "wc.on(dash + 'ipc-invoke', f)",
    'import { protocol as p }': "import { protocol as p } from 'electron'\np.handle('redlog-eval', h)",
    'const { protocol: p } = require': "const { protocol: p } = require('electron')\np.handle('x', h)",
    'session.defaultSession.protocol variable': "const p = session.defaultSession.protocol\np.handle('redlog-screenshot', h)",
    'electron.protocol variable, renamed again': "import * as electron from 'electron'\nconst p = electron.protocol\nconst q = p\nq.handle('x', h)",
    "['protocol']": "const p = session['protocol']\np.registerFileProtocol('x', h)",
    'destructured handle': "import { protocol as p } from 'electron'\nconst { handle } = p\nhandle('x', h)",
    'protocol[k]': "import { protocol as p } from 'electron'\np[k]('x', h)"
  }
  for (const [name, src] of Object.entries({ ...BYPASSES, ...MORE_BYPASSES, ...IPC_EVENT_BYPASSES })) {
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

  // MAY_VIOLATE skips a file with none of the rules' words in it. A name or
  // a string spelled with escapes holds none of them in its source text, and
  // is read all the same.
  it('reads a file that spells a name only through escapes', () => {
    for (const src of [
      'const \\u0069pcMain = load()',
      'const \\u{69}pcMain = load()',
      "load()['\\x69pcMain'].handle('a:b', f)",
      "load()['\\151pcMain']",
      "load()['ip\\\ncMain']",
      "wc.on('\\u0069pc-m\\u0065ssage', f)"
    ]) {
      expect(MAY_VIOLATE.test(src.replace(/\\[ux0-7\n].*/s, '')), `the plain part of ${src} holds no rule word`).toBe(false)
      expect(violations('src/main/x.ts', src).length, src).toBeGreaterThan(0)
    }
  })

  it('what it allows', () => {
    // A type import in a file that registers nothing; prose in a comment; the
    // gate built in index.ts under its name; the register parameter named ipc.
    expect(violations('src/main/x.ts', "import type { IpcMain } from 'electron'\nexport type X = IpcMain")).toEqual([])
    expect(violations('src/main/x.ts', "// ipcMain.handle('a:b') and webContents.ipc\nexport const y = 1")).toEqual([])
    expect(violations('src/main/index.ts', "import { gateMainIpc } from './ipc/gate'\nconst ipc = gateMainIpc({ mode: () => 'live' })")).toEqual([])
    expect(violations('src/main/x.ts', "export function r(ipc: GatedIpc) { ipc.handle('a:b', f) }")).toEqual([])
    expect(violations('src/main/x.ts', "import type { GatedIpc } from './gate'\nexport function r(ipc: Pick<GatedIpc, 'handle'>) {}")).toEqual([])
    // The one allowlisted scheme, from the one file; literal keys on Electron.
    expect(violations('src/main/index.ts', "protocol.handle('redlog-screenshot', h)")).toEqual([])
    expect(violations('src/main/x.ts', "import { app } from 'electron'\napp['getPath']('home')\nconst a = [1][i]")).toEqual([])
    // A module path or an outcome name that only contains 'ipc-'; a URL's protocol read.
    expect(violations('src/main/x.ts', "import { x } from '../../core/ipc-outcome'\nconst m = '../core/' + 'ipc-outcome'\nconst e = `ipc-gate-${'breached'}`")).toEqual([])
    expect(violations('src/main/x.ts', "if (new URL(u).protocol === 'https:') go()\nconst label = 'console' + ' log'")).toEqual([])
    // The allowlisted scheme from index.ts under an alias is still allowed.
    expect(violations('src/main/index.ts', "import { protocol as p } from 'electron'\np.handle('redlog-screenshot', h)")).toEqual([])
  })

  it('reads the agent adapters and the bundled plugins, and .jsx/.mjs files', () => {
    const files = scanned()
    expect(files.filter((f) => f.startsWith('optional-plugins/') && f.endsWith('/adapter.ts')).length).toBeGreaterThanOrEqual(2)
    expect(files.some((f) => f.startsWith('plugins/c2-tailers/'))).toBe(true)
    expect(violations('src/x.jsx', "const { ipc } = frame\nexport const X = () => <div />")).not.toEqual([])
    expect(violations('src/x.mjs', "import { ipcMain } from 'electron'")).not.toEqual([])
  })
})
