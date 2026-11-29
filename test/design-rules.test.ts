import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { repoRelative } from './helpers/repo-path'

// UIUX-STANDARD §21 source conventions. Numerical token contrast belongs in
// design-tokens.test.ts; lane-colours.test.ts owns lane uniformity.

const ROOT = path.join(__dirname, '..')

function rendererFiles(): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name)) out.push(p)
    }
  }
  walk(path.join(ROOT, 'src', 'renderer', 'src'))
  return out
}
// Forward slashes on every platform: the rules below find a file by the end of
// its path, and `path.relative` writes `components\FilterBar.tsx` on Windows.
const RENDERER = rendererFiles().map((f) => ({ f: repoRelative(ROOT, f), src: fs.readFileSync(f, 'utf-8') }))

describe('UIUX §21 · source rules', () => {
  it('no text-white anywhere in the renderer', () => {
    const bad = RENDERER.filter(({ src }) => /\btext-white\b/.test(src)).map((x) => x.f)
    expect(bad).toEqual([])
  })

  it('no sub-13px bracket type outside the HUD (§2 floor)', () => {
    // HUD/overlay has its own 11px floor and is exempt. The regex catches every
    // bracketed size 1–12px, not just 10–12: HttpHistoryPanel shipped `text-[9px]`
    // badges that slipped straight past the old `1[012]` bound (m4). The `text-xs`
    // utility (12px) is the panel's own baseline and out of scope for this rule.
    const bad = RENDERER
      .filter(({ f }) => !/Overlay|hud/i.test(f))
      .filter(({ src }) => /text-\[([1-9]|1[0-2])px\]/.test(src))
      .map((x) => x.f)
    expect(bad).toEqual([])
  })

  it('uses the neutral selected chip style on the audited filters (§4)', () => {
    const audited = [
      ['FilterBar', /filter\.inScopeOnly|filter\.tier === 'chained'|filter\.hidePersonal|\bactive/],
      ['ScreenshotsView', /triggerFilter === chip\.id/],
      ['LootPanel', /typeFilter === chip\.id/],
      ['SearchPanel', /typeFilter === type/]
    ] as const

    for (const [component, condition] of audited) {
      const { src } = RENDERER.find(({ f }) => f.endsWith(`/${component}.tsx`))!
      const branches = [...src.matchAll(new RegExp(`\\$\\{\\s*(${condition.source})\\s*\\?\\s*([^\\n:]+?)\\s*:`, 'g'))]
      expect(branches.map(([, , selected]) => selected.trim()), component)
        .toEqual(Array<string>(component === 'FilterBar' ? 4 : 1).fill('SELECTED_CHIP'))
    }

    const { src } = RENDERER.find(({ f }) => f.endsWith('/Button.tsx'))!
    const style = src.match(/SELECTED_CHIP = '([^']+)'/)?.[1] ?? ''
    expect(style).not.toMatch(/red-|(?:bg|border|text)-redlog-(?:danger|accent)/)
    expect(style.split(' ')).toEqual(expect.arrayContaining(['bg-redlog-elevated', 'border-redlog-border']))
  })

  it('danger red never colours numeric text (§C numeric exception)', () => {
    // `text-redlog-danger…">3` — a digit right after a danger-red span open.
    const bad = RENDERER
      .filter(({ src }) => /text-redlog-danger[^"']*"[^>]*>\s*\d/.test(src))
      .map((x) => x.f)
    expect(bad).toEqual([])
  })
})
