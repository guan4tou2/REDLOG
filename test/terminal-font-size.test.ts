import { describe, expect, it } from 'vitest'
import { clampFontSize, DEFAULT_FONT_SIZE, FONT_MIN, FONT_MAX } from '../src/renderer/src/lib/terminalFont'

// The key bindings step the size by one and the stored value is parsed back
// through the same range. Before this, only the parser had bounds: holding ⌘+
// could persist 33, and the next launch silently reset the operator's choice
// to the default. The range is the contract, so it is what is asserted.
describe('terminal font size bounds', () => {
  it('steps up to the maximum and stops', () => {
    expect(clampFontSize(DEFAULT_FONT_SIZE + 1)).toBe(DEFAULT_FONT_SIZE + 1)
    expect(clampFontSize(FONT_MAX)).toBe(FONT_MAX)
    expect(clampFontSize(FONT_MAX + 1)).toBe(FONT_MAX)
    expect(clampFontSize(FONT_MAX + 100)).toBe(FONT_MAX)
  })

  it('steps down to the minimum and stops', () => {
    expect(clampFontSize(DEFAULT_FONT_SIZE - 1)).toBe(DEFAULT_FONT_SIZE - 1)
    expect(clampFontSize(FONT_MIN)).toBe(FONT_MIN)
    expect(clampFontSize(FONT_MIN - 1)).toBe(FONT_MIN)
    expect(clampFontSize(0)).toBe(FONT_MIN)
  })

  it('rounds a fractional size rather than storing it', () => {
    expect(clampFontSize(12.4)).toBe(12)
    expect(clampFontSize(12.6)).toBe(13)
  })

  it('falls back to the default for a value that is not a number', () => {
    expect(clampFontSize(Number.NaN)).toBe(DEFAULT_FONT_SIZE)
    expect(clampFontSize(Number.POSITIVE_INFINITY)).toBe(DEFAULT_FONT_SIZE)
  })
})

// xterm draws on a canvas from a colour string, so the terminal and the replay
// cannot read the stylesheet's token. They used two other blacks (#0a0a0a,
// #09090b) beside the app's #121214 until this held them to the token (#154).
describe('terminal canvas', () => {
  it('is the app background token, in the bundled monospace face', async () => {
    const { readFileSync } = await import('node:fs')
    const { TERMINAL_BACKGROUND, TERMINAL_FONT_FAMILY } = await import('../src/renderer/src/lib/terminalFont')
    const css = readFileSync('src/renderer/src/styles/index.css', 'utf8')
    const token = /--color-redlog-bg:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1]
    expect(TERMINAL_BACKGROUND.toLowerCase()).toBe(token?.toLowerCase())
    expect(TERMINAL_FONT_FAMILY).toContain("'JetBrains Mono'")
    expect(DEFAULT_FONT_SIZE).toBe(13)
  })
})
