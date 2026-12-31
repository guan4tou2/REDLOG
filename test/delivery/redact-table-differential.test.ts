import { describe, expect, it } from 'vitest'
import { deliveryRedactionPolicy, redactForDelivery } from '../../src/core/delivery/redact'

// AWS CLI tables with random borders, blanks and empty cells. A reference of
// the earlier rule (a value row with as many cells as the header is matched by
// cell index, any other by the column under the name's first character) names
// the value cells it masks; every one of them must still be masked. Seeded, so
// a failure repeats.

const SECRET = ['Secret', 'AccessKey'].join('')
const SESSION = ['Session', 'Token'].join('')
const HEADER_WORDS = ['A', 'Note', SECRET, SESSION, '']

function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Cell { start: number; end: number }

/** Cells between `|` bars, trimmed, empty ones kept (as the engine cuts them). */
function cellsOf(row: string): Cell[] {
  const cells: Cell[] = []
  let from = 0
  for (let i = 0; i <= row.length; i++) {
    if (i < row.length && row[i] !== '|') continue
    let a = from
    let b = i
    while (a < b && row[a] === ' ') a++
    while (b > a && row[b - 1] === ' ') b--
    cells.push({ start: a, end: b })
    from = i + 1
  }
  return cells
}

function row(rand: () => number, words: string[]): string {
  const bar = (): string => (rand() < 0.3 ? '||' : '|')
  const pad = (): string => ' '.repeat(Math.floor(rand() * 3))
  let out = rand() < 0.85 ? bar() : ''
  words.forEach((w, k) => {
    out += pad() + w + pad()
    if (k < words.length - 1 || rand() < 0.85) out += bar()
  })
  return out
}

/** The value cells the earlier rule masks. */
function referenceMasked(header: string, values: string): string[] {
  const cells = cellsOf(header)
  const vals = cellsOf(values)
  if (cells.length < 2 || vals.length < 2) return []
  const out: string[] = []
  cells.forEach((c, k) => {
    const name = header.slice(c.start, c.end)
    if (name !== SECRET && name !== SESSION) return
    const v = vals.length === cells.length ? vals[k] : vals.find((x) => x.start <= c.start && c.start < x.end + 1)
    if (v && v.end > v.start) out.push(values.slice(v.start, v.end))
  })
  return out
}

describe('AWS table value cells stay masked under random borders', () => {
  it('3,000 seeded tables, plain text and in a JSON string', () => {
    const rand = seeded(414)
    const policy = deliveryRedactionPolicy({ denylist: [], lootValues: [] })
    const misses: string[] = []
    for (let n = 0; n < 3000; n++) {
      const width = 2 + Math.floor(rand() * 3)
      const header = row(rand, Array.from({ length: width }, () => HEADER_WORDS[Math.floor(rand() * HEADER_WORDS.length)]))
      const valueWidth = width + Math.floor(rand() * 3) - 1
      const words = Array.from({ length: Math.max(1, valueWidth) }, (_, k) => (rand() < 0.2 ? '' : `Zv${n}q${k}k`))
      const values = row(rand, words)
      const expected = referenceMasked(header, values)
      if (expected.length === 0) continue
      for (const text of [`${header}\n${values}`, JSON.stringify({ o: `${header}\n${values}` })]) {
        const red = redactForDelivery({ agentType: 'shell', data: { command: text } }, policy)
        const outText = (red.data as { command: string }).command
        for (const token of expected) if (outText.includes(token)) misses.push(`${JSON.stringify(text)} keeps ${token}`)
      }
    }
    expect(misses.slice(0, 5), `${misses.length} value cells left`).toEqual([])
  })
})
