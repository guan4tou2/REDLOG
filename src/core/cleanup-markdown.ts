// The cleanup list as a Markdown file (Spec 081 FR-008, FR-009).
//
// The rows are what `deliver()` let out of an approved `cleanup` plan: the
// to-dos and their amendments, masked as the preview said. Nothing is added
// that is not in a row. An amendment whose to-do was not delivered is not
// read, so a withheld to-do leaves nothing of itself here. Single-line fields
// go through the #317 rules (`code`), recorded notes are fenced (`fenced`).
// Only `export-events-file.ts` imports this file.

import { code, fenced } from './markdown-text'
import { compareCodeUnits } from './code-unit-order'
import { kindTagOf } from './kinds/tag'

export interface CleanupMarkdownRow {
  id: string
  timestamp: number
  /** When the row was stored: amendments fold in this order, as the
   *  Inspector's queryMarkerAmendments reads them, not by their claimed time. */
  createdAt?: number
  agentType: string
  targetId?: string | null
  data?: Record<string, unknown> | null
}

export interface CleanupMarkdownHeader {
  project: string
  exportedAt: string
  exportPlan: { id: string; fingerprint: string }
}

const str = (v: unknown): string | undefined => typeof v === 'string' ? v : undefined

/** Collects the delivered rows, then writes the list in time order. */
export class CleanupMarkdownList {
  private readonly todos: CleanupMarkdownRow[] = []
  private readonly amendments: CleanupMarkdownRow[] = []

  add(row: CleanupMarkdownRow): void {
    if (kindTagOf(row.agentType, row.data ?? {}) === 'marker:amended') this.amendments.push(row)
    else this.todos.push(row)
  }

  /** How many to-dos the file lists. */
  get size(): number { return this.todos.length }

  render(header: CleanupMarkdownHeader): string {
    // The latest amendment of each field wins, in the Inspector's order
    // (stored time, then the order rows were delivered), so a corrected clock
    // cannot make the file and the screen disagree on what a to-do says.
    const latest = new Map<string, { title?: string; notes?: string }>()
    const order = this.amendments.map((row, at) => ({ row, at }))
      .sort((x, y) => (x.row.createdAt ?? 0) - (y.row.createdAt ?? 0) || x.at - y.at).map((x) => x.row)
    for (const a of order) {
      const id = str(a.data?.markerId)
      if (!id) continue
      const now = latest.get(id) ?? {}
      if (str(a.data?.title) !== undefined) now.title = str(a.data?.title)
      if (str(a.data?.notes) !== undefined) now.notes = str(a.data?.notes)
      latest.set(id, now)
    }
    const items = [...this.todos].sort((x, y) => x.timestamp - y.timestamp || compareCodeUnits(x.id, y.id)).map((row) => {
      const amended = latest.get(row.id) ?? {}
      const title = amended.title ?? str(row.data?.title) ?? ''
      const notes = amended.notes ?? str(row.data?.notes) ?? ''
      const target = row.targetId ? code(row.targetId) : 'no target'
      return `### ${code(title || 'Untitled')}\n\n${new Date(row.timestamp).toISOString()}, event ${code(row.id)}, target ${target}\n\n`
        + (notes ? fenced(notes, 'text') : 'No notes.\n')
    })
    return `# Cleanup to-dos: ${code(header.project)}\n\n`
      + `Exported from RedLog at ${code(header.exportedAt)}.\n`
      + `Export plan ${code(header.exportPlan.id)}, fingerprint ${code(header.exportPlan.fingerprint)}.\n`
      + 'Times are UTC. Titles and notes are quoted as delivered, after masking, with their latest amendment.\n\n'
      + '## Cleanup to-dos\n\n'
      + (items.length ? items.join('\n') : 'No cleanup to-dos.\n')
      + '\n'
  }
}

/** The closing section: what was listed, what was withheld and why, and the
 *  delivery record every file export carries. */
export function cleanupMarkdownFooter(listed: number, record: { withheld?: object }): string {
  const withheld = (Object.entries(record.withheld ?? {}) as Array<[string, unknown]>).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0)
  const total = withheld.reduce((sum, [, n]) => sum + n, 0)
  return `## Delivery\n\n${listed} cleanup to-do${listed === 1 ? ' is' : 's are'} listed.\n`
    + (total ? `${total} row${total === 1 ? ' was' : 's were'} withheld and ${total === 1 ? 'is' : 'are'} not in this file (${withheld.map(([why, n]) => `${why} ${n}`).join(', ')}).\n` : 'Nothing was withheld.\n')
    + '\n' + fenced(JSON.stringify(record, null, 2), 'json')
}
