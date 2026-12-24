// Rows, cells and caps shared by the scan output parsers (scan-preview.ts).

/** Rows returned; the rest are counted in `total`. */
export const SCAN_PREVIEW_MAX_ROWS = 500
/** Characters kept of one cell. */
export const SCAN_PREVIEW_MAX_CELL = 256
/** One JSON record larger than this is counted as unreadable, not parsed. */
export const SCAN_PREVIEW_MAX_RECORD = 4 * 1024 * 1024

/** What the parsers hand back before the caller adds the byte counts. */
export interface ParsedRows {
  rows: string[][]
  total: number
  unreadable: number
  incomplete: boolean
}

// C0 and C1 controls, and the bidirectional and zero-width marks that can make
// a cell read as something it is not. Tab and newline become a space.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g

/** One cell as shown: a string, hidden characters made visible, length capped. */
export function scanCell(value: unknown): string {
  if (value === undefined || value === null) return ''
  const text = typeof value === 'string' ? value
    : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
  const clean = text.slice(0, SCAN_PREVIEW_MAX_CELL * 2).replace(/[\t\n\r]+/g, ' ').replace(HIDDEN, '�')
  return clean.length > SCAN_PREVIEW_MAX_CELL ? clean.slice(0, SCAN_PREVIEW_MAX_CELL - 1) + '…' : clean
}

/** Keeps the first rows and counts all of them. */
export class RowSink {
  rows: string[][] = []
  total = 0
  unreadable = 0
  push(row: string[]): void {
    this.total++
    if (this.rows.length < SCAN_PREVIEW_MAX_ROWS) this.rows.push(row)
  }
  result(incomplete: boolean): ParsedRows {
    return { rows: this.rows, total: this.total, unreadable: this.unreadable, incomplete }
  }
}

