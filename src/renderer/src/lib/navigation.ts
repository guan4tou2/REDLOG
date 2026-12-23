import type { SettingsPage } from '../components/Settings'

// A navigation target is a view id, or `settings/<page>` for one page of
// Settings. Settings used to open on its first page from every link, so
// "periodic capture settings" and the broken-chain issue both landed on Hooks.
//
// Two pages take a query: `scope` a `candidate` (a target to add), and
// `captureControl` a `source` — the capture health id of the row to land on
// (`agent-claude-code`, `screenshot`, `file-watcher`, …). A warning about one
// source used to open the whole page and leave the operator to find it.

/** What a link may carry to the page it opens. */
interface SettingsTargetOptions { candidate?: string; source?: string }

/** Health ids are lowercase words joined by `-` or `.` (`<plugin>.<entry>`). */
const SOURCE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** The target that opens one Settings page. */
export function settingsTarget(page: SettingsPage, { candidate, source }: SettingsTargetOptions = {}): string {
  const query = new URLSearchParams()
  if (page === 'scope' && candidate) query.set('candidate', candidate)
  if (page === 'captureControl' && source && SOURCE_ID.test(source)) query.set('source', source)
  const text = query.toString()
  return `settings/${page}${text ? `?${text}` : ''}`
}

/** Pages that became a section of another (#138 S2). A target that still
 *  names one opens the page its settings are on now, not an empty pane. */
const MERGED_PAGE = new Map<string, SettingsPage>([['hud', 'general'], ['loot', 'retention']])

export function parseTarget(target: string): { view: string; settingsPage?: SettingsPage; scopeCandidate?: string; sourceId?: string } {
  const [view, rest] = target.split('/', 2)
  const [page, query] = (rest ?? '').split('?', 2)
  if (view !== 'settings' || !page) return { view }
  const params = new URLSearchParams(query)
  const candidate = page === 'scope' ? params.get('candidate')?.slice(0, 2048) : undefined
  const source = page === 'captureControl' ? params.get('source') : null
  return {
    view, settingsPage: MERGED_PAGE.get(page) ?? (page as SettingsPage),
    ...(candidate ? { scopeCandidate: candidate } : {}),
    ...(source && SOURCE_ID.test(source) ? { sourceId: source } : {})
  }
}

/** What `redlog:navigate` carries. A bare target is a page move, which ends the
 *  way back; `jump` says the link sits inside the page on screen, so the way
 *  back is kept (lib/returnTrail.ts). */
export type NavigateRequest = { target: string; jump?: boolean }

/** A link inside a page asks App to move there and keep the way back. */
export function requestJump(target: string): void {
  window.dispatchEvent(new CustomEvent<NavigateRequest>('redlog:navigate', { detail: { target, jump: true } }))
}

export function readNavigateRequest(detail: unknown): NavigateRequest | null {
  if (typeof detail === 'string') return detail ? { target: detail } : null
  const d = detail as Partial<NavigateRequest> | null
  return d && typeof d.target === 'string' && d.target ? { target: d.target, jump: d.jump === true } : null
}
