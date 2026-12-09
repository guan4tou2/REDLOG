import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { stableKey } from '../src/core/read-contract'

describe('read contract (Spec 074 T020)', () => {
  it('has no imports, including type imports', () => {
    const file = path.resolve(__dirname, '../src/core/read-contract.ts')
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const imports: string[] = []
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isImportTypeNode(node) ||
        (ts.isExportDeclaration(node) && node.moduleSpecifier) ||
        (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require')))) imports.push(node.getText(source))
      ts.forEachChild(node, visit)
    }
    visit(source)
    expect(imports).toEqual([])
  })

  it('compares equivalent object parameters without hiding distinct questions', () => {
    expect(stableKey({ excluded: undefined, scope: { a: true, b: false }, tags: ['b', 'a'] }))
      .toBe(stableKey({ tags: ['b', 'a'], scope: { b: false, a: true } }))
    expect(stableKey({ tags: ['b', 'a'] })).not.toBe(stableKey({ tags: ['a', 'b'] }))
    expect(stableKey({ tag: null })).not.toBe(stableKey({}))
    expect(stableKey({ ['__proto__']: true })).not.toBe(stableKey({}))
    expect(() => stableKey({ limit: Infinity })).toThrow(TypeError)
  })
})
