// The content reader's display options (A3): only matching lines, line
// numbers, and terminal colour. All three change what is drawn, never what is
// stored: copy and save still hand back the recorded bytes, and the reader
// stops offering to mark a selection while any of them is on, because a
// selection on a transformed view no longer maps onto byte offsets.

/** One run of text with the colour and weight the terminal gave it. */
export interface StyledRun { text: string; fg?: number; bold?: boolean }

/** CSI (`ESC [ … final`), OSC (`ESC ] … BEL|ESC \`) and the two-byte escapes. */
// eslint-disable-next-line no-control-regex
const ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g

/** The text with every terminal escape removed. */
export function stripAnsi(text: string): string {
  return text.replace(ESCAPE, '')
}

/** Splits text into runs by its SGR (`ESC [ … m`) colour and bold codes. Other
 *  escapes (cursor moves, titles) are dropped: they describe a screen, not
 *  text. 256-colour and truecolour codes are read past and drawn uncoloured. */
export function parseAnsi(text: string): StyledRun[] {
  const runs: StyledRun[] = []
  let fg: number | undefined
  let bold = false
  let at = 0
  const push = (s: string): void => {
    if (!s) return
    const last = runs[runs.length - 1]
    if (last && last.fg === fg && Boolean(last.bold) === bold) { last.text += s; return }
    runs.push({ text: s, ...(fg !== undefined ? { fg } : {}), ...(bold ? { bold } : {}) })
  }
  ESCAPE.lastIndex = 0
  for (let m = ESCAPE.exec(text); m; m = ESCAPE.exec(text)) {
    push(text.slice(at, m.index))
    at = m.index + m[0].length
    const sgr = /^\x1b\[([0-9;]*)m$/.exec(m[0]) // eslint-disable-line no-control-regex
    if (!sgr) continue
    const codes = sgr[1] === '' ? [0] : sgr[1].split(';').map((c) => Number(c || 0))
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]
      if (c === 0) { fg = undefined; bold = false }
      else if (c === 1) bold = true
      else if (c === 22) bold = false
      else if (c === 39) fg = undefined
      else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) fg = c
      else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0
    }
  }
  push(text.slice(at))
  return runs
}

/** The colour class for an SGR foreground, from the app's palette: the
 *  terminal's eight colours map to the states they usually carry. */
export function ansiClass(run: StyledRun): string {
  const base = run.fg === undefined ? '' : ANSI_FG[(run.fg >= 90 ? run.fg - 60 : run.fg)] ?? ''
  return run.bold ? `${base} font-semibold`.trim() : base
}
const ANSI_FG: Record<number, string> = {
  30: 'text-redlog-text-faint', 31: 'text-redlog-danger', 32: 'text-redlog-safe', 33: 'text-redlog-warn',
  34: 'text-redlog-cyan', 35: 'text-redlog-accent', 36: 'text-redlog-cyan', 37: 'text-redlog-text'
}

/** A line of the section on screen, numbered from the section's first line. */
export interface ViewLine { n: number; text: string }

/** The section's lines; with `grep`, only those containing it. With `ansi`
 *  the match is against the text without its escapes, as it is drawn. */
export function viewLines(text: string, grep?: string, ansi = false): ViewLine[] {
  const lines = text.split('\n').map((line, i) => ({ n: i + 1, text: line.endsWith('\r') ? line.slice(0, -1) : line }))
  // A section that ends with a newline has no line after it.
  if (lines.length > 1 && lines[lines.length - 1].text === '' && text.endsWith('\n')) lines.pop()
  return grep ? lines.filter((l) => (ansi ? stripAnsi(l.text) : l.text).includes(grep)) : lines
}
