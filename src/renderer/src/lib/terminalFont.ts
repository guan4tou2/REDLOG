// Terminal font size, shared by the key bindings and the persisted value.
//
// The two used to carry their own bounds: the parser accepted 8–32 and the
// keyboard had none, so a held ⌘+ could persist a size the next launch would
// reject. One range, one place.

export const FONT_MIN = 8
export const FONT_MAX = 32
export const DEFAULT_FONT_SIZE = 13

// Prefer a Nerd Font if the operator has one installed, so powerline
// separators and prompt glyphs render instead of showing as tofu. The live
// terminal and the session replay draw with the same stack.
// Without one, the app's own bundled JetBrains Mono (`styles/fonts.ts`) comes
// before the system monospace, so the terminal reads in the same face as every
// other monospace field.
export const TERMINAL_FONT_FAMILY = "'MesloLGS NF', 'FiraCode Nerd Font', 'JetBrainsMono Nerd Font', 'Hack Nerd Font', 'JetBrains Mono', 'SF Mono', 'Menlo', 'Monaco', 'Consolas', monospace"

/** The canvas behind the live terminal and the session replay. xterm takes a
 *  colour string, not a CSS variable, so this repeats `--color-redlog-bg`
 *  (`styles/index.css`); `test/terminal-font-size.test.ts` holds the two equal. */
export const TERMINAL_BACKGROUND = '#121214'

/** Keeps a requested size inside the range the parser accepts. */
export function clampFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_FONT_SIZE
  return Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(size)))
}
