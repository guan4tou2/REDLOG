// Fact previews of scan tool output files (#176, with #5).
//
// An operator attaches the file a tool wrote (`redlog attach out.xml`, the
// Evidence page, or a drop). RedLog keeps the hashed copy as it always has;
// this module reads that copy for display and nothing else. Nothing it returns
// is stored, chained or exported.
//
// What is shown is what the tool wrote, column by column: Nmap host, port,
// protocol, state, service and version; ffuf URL, status, length and words;
// nuclei template, matched-at and the severity field as the template declared
// it. RedLog adds no rating, ranking or interpretation of its own.
//
// The parsers are pure and bounded:
//   - the caller reads at most `SCAN_PREVIEW_MAX_READ` bytes; what was not read
//     is reported as unread bytes, never as "no more rows";
//   - at most `SCAN_PREVIEW_MAX_ROWS` rows are returned, and `total` counts
//     every row found in the part that was read;
//   - a file that stops early (a scan still running, a cut copy) keeps the
//     rows that were complete and says the file is incomplete;
//   - XML is scanned by hand: a DOCTYPE is skipped, never processed, so no
//     entity is defined or expanded and nothing outside the file is fetched.

import { parseNmapXml } from './scan-preview-nmap'
import { parseFfufJson, parseNucleiJson, parseNucleiJsonl } from './scan-preview-json'
import type { CommandNamingFile } from './scan-output-flags'

export type ScanFormat = 'nmap-xml' | 'ffuf-json' | 'nuclei-jsonl' | 'nuclei-json'
export type ScanColumn =
  | 'host' | 'port' | 'protocol' | 'state' | 'service' | 'version'
  | 'url' | 'status' | 'length' | 'words'
  | 'template' | 'matched_at' | 'severity'

export const SCAN_COLUMNS: Record<ScanFormat, readonly ScanColumn[]> = {
  'nmap-xml': ['host', 'port', 'protocol', 'state', 'service', 'version'],
  'ffuf-json': ['url', 'status', 'length', 'words'],
  'nuclei-jsonl': ['template', 'matched_at', 'severity'],
  'nuclei-json': ['template', 'matched_at', 'severity']
}

/** Bytes of the saved file read for one preview. */
export const SCAN_PREVIEW_MAX_READ = 16 * 1024 * 1024

export interface ScanPreview {
  format: ScanFormat
  columns: readonly ScanColumn[]
  /** The first rows, at most `SCAN_PREVIEW_MAX_ROWS`, one string per column. */
  rows: string[][]
  /** Rows found in the part of the file that was read. */
  total: number
  /** Records present in the part read that could not be parsed. */
  unreadable: number
  /** The part read ends before the tool closed its document or last record,
   *  or the file was not read to its end (`readBytes < fileBytes`). */
  incomplete: boolean
  /** Bytes read, and the size of the saved file. */
  readBytes: number
  fileBytes: number
}

/** What `content:scanPreview` answers: the preview, and which of the commands
 *  the attached file's row lists name this file as their output. */
export interface ScanArtifactPreview {
  preview: ScanPreview
  namedBy: CommandNamingFile[]
}

/** Which tool wrote this text, judged from its first bytes, or null. The file
 *  name is not consulted: an operator may call a file anything. */
export function detectScanFormat(text: string): ScanFormat | null {
  const head = text.slice(0, 8192).replace(/^\uFEFF/, '').trimStart()
  if (head.startsWith('<')) return /<nmaprun[\s>]/.test(head) ? 'nmap-xml' : null
  if (/^\{\s*"template-id"\s*:/.test(head)) return 'nuclei-jsonl'
  if (/^\[\s*\{\s*"template-id"\s*:/.test(head)) return 'nuclei-json'
  if (/^\{\s*"commandline"\s*:/.test(head) && /"results"\s*:/.test(text.slice(0, 65536))) return 'ffuf-json'
  return null
}

/** The preview of one saved file, or null when no supported tool wrote it.
 *  `text` is the part that was read; `fileBytes` the whole file's size. */
export function parseScanOutput(text: string, readBytes: number, fileBytes: number): ScanPreview | null {
  const format = detectScanFormat(text)
  if (!format) return null
  const cut = readBytes < fileBytes
  const parsed = format === 'nmap-xml' ? parseNmapXml(text)
    : format === 'ffuf-json' ? parseFfufJson(text)
      : format === 'nuclei-json' ? parseNucleiJson(text)
        : parseNucleiJsonl(text)
  return {
    format, columns: SCAN_COLUMNS[format], ...parsed,
    incomplete: parsed.incomplete || cut, readBytes, fileBytes
  }
}
