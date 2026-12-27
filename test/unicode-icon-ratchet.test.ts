import { expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import glob from 'fast-glob'
import ts from 'typescript'
import { repoRelative } from './helpers/repo-path'

const ROOT = path.join(__dirname, '..')
const GLYPHS = /[✕↗⚠↻⛓⏸]/g

// What is left, by file. A file may lose a glyph (lower its entry, or remove
// it); it may not gain one, and no other file may start.
//
// The HUD draws its own marks from inline styles and was not part of this pass.
// The other three each hold ONE member of a set of marks that is read together:
// the verdict marks (✓ ▲ ✗), the two tier marks (⛓ ⌇) and the fourteen lane
// glyphs. Replacing one member with a Phosphor icon leaves two stroke weights in
// one legend, so each set waits to be replaced whole.
const ALLOWED: Record<string, Record<string, number>> = {
  'src/renderer/src/OverlayApp.tsx': { '✕': 2, '⚠': 1, '↻': 1 },
  'src/renderer/src/components/EvidenceVerify.tsx': { '⚠': 1 },
  'src/renderer/src/components/TierBadge.tsx': { '⛓': 1 },
  'src/renderer/src/components/timeline/TypeLegend.tsx': { '✕': 1 }
}

it('does not add Unicode icons to renderer TSX', () => {
  const counts: Record<string, Record<string, number>> = {}
  for (const file of glob.sync('src/renderer/src/**/*.tsx', { cwd: ROOT, absolute: true })) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX)
    const glyphs: Record<string, number> = {}
    // AST literal nodes exclude both TypeScript and JSX comments.
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) {
        for (const glyph of node.text.match(GLYPHS) ?? []) glyphs[glyph] = (glyphs[glyph] ?? 0) + 1
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    if (Object.keys(glyphs).length) counts[repoRelative(ROOT, file)] = glyphs
  }
  expect(counts).toEqual(ALLOWED)
})
