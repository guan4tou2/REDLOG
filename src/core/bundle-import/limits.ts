// #315 revision 3, gap 1: what an imported bundle may hold. Sizes are bytes
// actually read, never a size the file system or an archive states.

export interface ImportLimits {
  /** Bytes copied into staging, all files together. */
  totalBytes: number
  files: number
  /** Directory levels below the bundle folder. */
  depth: number
  /** Rows across events.jsonl and events_logged.jsonl. */
  rows: number
  /** Bytes in the longest line of an events file. */
  lineBytes: number
  /** Nesting of arrays and objects in a line or its data. */
  jsonDepth: number
  /** Problem lines reported; the rest are counted. */
  problems: number
}

export const IMPORT_LIMITS: Readonly<ImportLimits> = Object.freeze({
  totalBytes: 2 * 1024 ** 3,
  files: 200_000,
  depth: 16,
  rows: 1_000_000,
  lineBytes: 64 * 1024 ** 2,
  jsonDepth: 64,
  problems: 200
})
