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
const RENDERER_TSX = RENDERER.filter(({ f }) => f.endsWith('.tsx'))

// Existing borders on translucent/nonstandard surfaces and opacity levels
// outside the /50 and /60 migration. Each file may only use the recorded tokens.
const BORDER_OPACITY_BASELINE: Record<string, number[]> = {
  'DashboardView.tsx': [50, 50],
  'HttpDetail.tsx': [60, 60],
  'ReturnTrail.tsx': [60],
  'StatusBar.tsx': [50],
  'timeline/TimelineDetailPane.tsx': [50],
  'timeline/TimelineMoreItems.tsx': [50],
  'timeline/TimelineQueryStrip.tsx': [80],
  'TimelineEventDetails.tsx': [60],
  'TranscriptView.tsx': [50, 60, 70],
  'timeline/CausalGraph.tsx': [60, 60],
  'timeline/TimelineAxis.tsx': [60],
  'timeline/TimelineDetailBar.tsx': [50],
  'timeline/TimelineEventInspector.tsx': [60, 60],
  'timeline/TimelineEventLog.tsx': [40, 60, 60],
  'timeline/TimelineLaneLabels.tsx': [30, 30, 60, 60],
  'timeline/TimelineLanesHeader.tsx': [60],
  'timeline/TimelineMinimap.tsx': [80],
  'timeline/TimelineTrackBackdrop.tsx': [25, 30, 50],
  'timeline/TimelineToolbar.tsx': [50, 50, 50, 80]
}

describe('UIUX §21 · source rules', () => {
  it('uses only the standard radius levels', () => {
    const bad = RENDERER_TSX
      .filter(({ src }) => /\brounded-(?:[a-z]{1,2}-)?(?:sm\b|md\b|2xl\b|3xl\b|\[)/.test(src))
      .map(({ f }) => f)
    expect(bad).toEqual([])
  })

  it('does not add opacity variants of the base border colour', () => {
    const actual = Object.fromEntries(RENDERER_TSX.flatMap(({ f, src }) => {
      const opacities = Array.from(src.matchAll(/\bborder-redlog-border\/(\d+)/g), ([, opacity]) => Number(opacity))
      return opacities.length ? [[f.replace(/^src\/renderer\/src\/components\//, ''), opacities.sort((a, b) => a - b)]] : []
    }))
    expect(actual).toEqual(BORDER_OPACITY_BASELINE)
  })

  // UI v2 design bans: no pulse. Loading skeletons are static at their final
  // height, and a status dot is emphasised by its colour or a ring.
  it('no pulse animation anywhere in the renderer', () => {
    const bad = RENDERER.filter(({ src }) => /\banimate-pulse|\banimate-ping\b/.test(src)).map((x) => x.f)
    expect(bad).toEqual([])
  })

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

  // The same floor, written the other way. The rule above reads class names,
  // and the timeline's count badge set its size in an inline style: 11px, in
  // the one place the class rule could not see, for as long as the rule has
  // existed. Found by measuring the rendered pages, not by reading code.
  it('no sub-13px inline font size outside the HUD (§2 floor)', () => {
    // xterm's own `fontSize` option is terminal content, not interface text.
    const TERMINAL = /SessionReplayPlayer|TerminalView|terminal/i
    const SMALL = /\bfontSize:\s*['"`]?(\d+(?:\.\d+)?)(?:px)?['"`]?\s*[,}]/g
    const bad: string[] = []
    for (const { f, src } of RENDERER) {
      if (/Overlay|hud/i.test(f) || TERMINAL.test(f)) continue
      for (const m of src.matchAll(SMALL)) if (Number(m[1]) < 13) bad.push(`${f}: fontSize ${m[1]}`)
    }
    expect(bad).toEqual([])
  })

  it('the inline-size rule can bite', () => {
    const SMALL = /\bfontSize:\s*['"`]?(\d+(?:\.\d+)?)(?:px)?['"`]?\s*[,}]/g
    const sizes = (src: string): number[] => [...src.matchAll(SMALL)].map((m) => Number(m[1]))
    expect(sizes("style={{ fontSize: 11, fontWeight: 800 }}")).toEqual([11])
    expect(sizes("style={{ fontSize: '12px' }}")).toEqual([12])
    expect(sizes("style={{ fontSize: COUNT_BADGE.fontPx, lineHeight: 1 }}")).toEqual([])
    expect(sizes("style={{ fontSize: 13 }}")).toEqual([13])
  })

  // `body { zoom: 0.9 }` draws 24 CSS px at 21.6, under the 24 a pointer
  // target should have (WCAG 2.5.8). A control sized 24px or 20px extends what
  // can be clicked instead of growing: HIT_AREA / HIT_AREA_20 (Button.tsx), or
  // the same `after:-inset-*` written out. Measured on the rendered pages:
  // the icon buttons, the status bar's and the terminal's were 22px.
  it('a control drawn at 24px or under extends its hit area', () => {
    const SMALL = /\b(?:w-6 h-6|h-6 w-6|min-w-6 min-h-6|w-5 h-5|h-5 w-5)\b/
    const bad: string[] = []
    for (const { f, src } of RENDERER) {
      if (/Overlay|hud/i.test(f)) continue
      src.split('\n').forEach((line, i) => {
        if (!SMALL.test(line) || !/className/.test(line)) return
        // A spinner is not a control.
        if (/animate-spin/.test(line)) return
        if (!/HIT_AREA|after:-inset-/.test(line)) bad.push(`${f}:${i + 1}`)
      })
    }
    expect(bad).toEqual([])
  })

  it('uses the neutral selected chip style on the audited filters (§4)', () => {
    // The filters draw their chips with the one FilterChip (#154), and that
    // chip's selected branch is SELECTED_CHIP. A chip written by hand again
    // would bring its own selected colour with it.
    for (const component of ['FilterBar', 'ScreenshotsView', 'LootPanel', 'HttpHistoryPanel']) {
      const { src } = RENDERER.find(({ f }) => f.endsWith(`/${component}.tsx`))!
      expect(src, component).toMatch(/<FilterChip\b/)
      expect(src, component).not.toMatch(/SELECTED_CHIP/)
    }
    const chip = RENDERER.find(({ f }) => f.endsWith('/FilterChip.tsx'))!.src
    expect(chip).toMatch(/pressed \? SELECTED_CHIP :/)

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

// Icons are Phosphor, at one weight (DESIGN.md, UIUX-STANDARD): regular,
// whose stroke matches the 1.5px the interface was drawn with. Lucide is on
// its way out; only the files below may still import it, and the list only
// shrinks (UI v2 icon migration, part 2 empties it and drops the package).
const LUCIDE_REMAINING = new Set([
  'components/ActivityReader.tsx',
  'components/ActivityResults.tsx',
  'components/ActivityRow.tsx',
  'components/CastResults.tsx',
  'components/DeliveryExcludedIcon.tsx',
  'components/EmptyState.tsx',
  'components/EventMarker.tsx',
  'components/EvidenceVerify.tsx',
  'components/ExportMenu.tsx',
  'components/FilterBar.tsx',
  'components/HttpDetail.tsx',
  'components/HttpHistoryPanel.tsx',
  'components/LootPanel.tsx',
  'components/PinBasket.tsx',
  'components/RecordingWorkspace.tsx',
  'components/ReplayCommand.tsx',
  'components/ScopeRulesEditor.tsx',
  'components/ScopeStatus.tsx',
  'components/ScreenshotsView.tsx',
  'components/SessionMarkdownExport.tsx',
  'components/SourceSessionPicker.tsx',
  'components/TargetsScopeHeader.tsx',
  'components/TargetView.tsx',
  'components/TerminalView.tsx',
  'components/TranscriptView.tsx',
  // Arrived from main (#433) after this list was counted; part 2 moves it.
  'components/targets/TargetsView.tsx',
])
describe('icon library', () => {
  it('imports Lucide only in the files not yet moved to Phosphor', () => {
    const lucide = RENDERER.filter(({ src }) => /from ['"]lucide-react['"]|require\(['"]lucide-react['"]\)/.test(src))
      .map(({ f }) => f.replace(/^src\/renderer\/src\//, ''))
    expect(lucide.filter((f) => !LUCIDE_REMAINING.has(f))).toEqual([])
    // A file that moved comes off the list, so it cannot slide back.
    expect([...LUCIDE_REMAINING].filter((f) => !lucide.includes(f))).toEqual([])
  })

  it('draws every Phosphor icon at the regular weight', () => {
    const offenders: string[] = []
    for (const { f, src } of RENDERER) {
      const m = /import \{([^}]*)\} from ['"]@phosphor-icons\/react['"]/.exec(src)
      if (!m) continue
      const names = m[1].split(',').map((p) => p.trim()).filter((p) => p && !p.startsWith('type '))
        .map((p) => p.split(/\s+as\s+/).pop()!)
      for (const name of names) {
        const tag = new RegExp(`<${name}\\b[^>]*\\bweight=(?!["']regular["'])`, 'g')
        if (tag.test(src)) offenders.push(`${f}: <${name} weight=…>`)
      }
      if (/IconContext/.test(src)) offenders.push(`${f}: IconContext`)
    }
    expect(offenders).toEqual([])
  })
})
