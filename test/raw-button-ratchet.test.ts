// UI/UX audit #592: `<button` and the shared `<Button` live side by side in
// components/. Some raw buttons are right (docs/UIUX-STANDARD.md §4.1 lists
// them: whole-row surfaces, icon-only controls with an aria-label, tab and
// list-item semantics); the rest are drift. Nobody is rewriting 220 of them in
// one change, so this is a ratchet: the raw count may go down, never up.
//
// To lower it: convert a raw button to `Button`/`IconButton` (or delete it),
// then set RAW_BUTTON_BASELINE to the new count (temporarily set it to 0 and
// read the "now" figure from the failure message). A new control that fits one of the §4.1 cases still
// adds to the count — raise the baseline in the same change and say why in the
// PR, so the growth is a decision someone reviewed.
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import glob from 'fast-glob'
import { repoRelative } from './helpers/repo-path'

const ROOT = path.join(__dirname, '..')

// Counted 2026-11-18: 213. 217 after the Evidence verification block replaced the Settings integrity page (its raw "upgrade"
// button became a Button); 213 once a screenshot row became one click target and its four action buttons left it.
// Earlier, 2026-11-11 (the #677 jump links and the #561 session picker trigger added one each; the
// Network page's custom VPN adapter remove became an IconButton), excluding the two files that implement
// the shared controls (they render the one raw <button> each).
// 2026-11-18: measured on the merged tree after the Timeline strip's retry links became Buttons, the
// Terminal strip lost its font/find buttons, and the Evidence change made a screenshot row one target
// and moved verification out of Settings.
// 2026-11-18: Timeline interval marks add a mark on a track (§4.1); both mark buttons are counted explicitly.
// 2026-11-19, UX defects batch 1: the marker dialog's Cancel became a Button.
// Project picker rename and delete use IconButton and Button.
// 2026-12-01: the raw-events type chips (two raw buttons) and their retry and clear links were deleted: 205 -> 202.
// 2026-12-01: the Inspector's severity chip and the transcript's two pick buttons were deleted: 201 -> 198.
// 2026-12-01: the Activity Reader's two step buttons became IconButtons: 198 -> 196.
// 2026-12-22, issue #129: the Loot retry and load-older buttons, the transcript's unseen pill and the swim-lane
// collapse became Buttons, and the two close X's became IconButtons. Baseline set to the measured count: 196 -> 181.
// 2026-12-23, issue #154: the HTTP history's method and status buttons, the loot and screenshot chips and the
// filter bar's toggles became FilterChip, and the three page tab rows one TabBar; both files own their raw
// <button> as Button.tsx does. 181 -> 168.
// 2026-12-24, #15: the transcript turn header is one whole-row toggle (§4.1). 168 -> 169.
// 2026-12-25, Spec 073 FR-038: the project menu's "Back up…" item, a menuitem beside the other three (§4.1). 169 -> 170.
// 2026-12-25, Spec 073 FR-039a: the project menu's "Recover into a copy…" item, a menuitem like its neighbours (§4.1). 170 -> 171.
// 2026-12-25, C3.4 UI v2 shell: the 9-row Sidebar (its rows, collapse toggle and badges) was deleted; the top bar's
// project button, omnibar, three view tabs and the recording status pill are raw buttons because each is a
// tab or a composite control with its own count or chord (§4.1, §28.1). Measured: 171 -> 172.
// 2026-12-25, C3.4 spec §8.1: the top bar's IP status, a composite of state word and address (§4.1). 172 -> 173.
// 2026-12-26, C3.4 UI v2 PR 3a: the Targets view's two fixed rows are one whole-row surface (§4.1, +1); the
// targets list's two retry links became Buttons (-2). Measured: 172 on main (recorded 173) -> 171.
const RAW_BUTTON_BASELINE = 171
const IMPLEMENTATIONS = new Set([
  'src/renderer/src/components/Button.tsx',
  'src/renderer/src/components/IconButton.tsx',
  'src/renderer/src/components/FilterChip.tsx',
  'src/renderer/src/components/TabBar.tsx'
])

function count(re: RegExp): number {
  let n = 0
  for (const file of glob.sync('src/renderer/src/components/**/*.tsx', { cwd: ROOT, absolute: true })) {
    if (IMPLEMENTATIONS.has(repoRelative(ROOT, file))) continue
    n += [...fs.readFileSync(file, 'utf8').matchAll(re)].length
  }
  return n
}

describe('raw <button> in components', () => {
  it('does not grow past the recorded baseline', () => {
    const raw = count(/<button\b/g)
    const shared = count(/<Button\b/g)
    expect(raw, `raw <button now ${raw} (baseline ${RAW_BUTTON_BASELINE}; shared <Button ${shared}). ` +
      'Use Button/IconButton, or see UIUX-STANDARD §4.1 and raise the baseline with a reason.')
      .toBeLessThanOrEqual(RAW_BUTTON_BASELINE)
  })
})

it('F5: timeline track controls remain visible to the raw-button ratchet', () => {
  const timeline = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/Timeline.tsx'), 'utf8')
  const tracks = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/timeline/TimelineCommandTracks.tsx'), 'utf8')
  expect(timeline + tracks, 'F5: no raw-button wrapper may hide timeline marks').not.toContain('TimelineMarkButton')
})
