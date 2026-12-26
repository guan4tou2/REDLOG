// C3.2(a), #315 revision 3: import a bundle folder as a read-only view, and
// open and close it (PR B2a). The preload exposes only the import until the
// renderer's view screens land (PR B2c).
//
//   bundleView:pickAndImport  folder dialog, then the import in its worker.
//                             Answers the outcome; a refusal names its stage
//                             and reason, anything else is `import-failed`
//                             with no detail.
//   bundleView:cancel         stops the running import; answers once its
//                             folder is gone.
//   bundleView:progress       (push) the stage the import has started.
//   bundleView:open           (id) opens a finished view read-only; denied in
//                             a view (close it first).
//   bundleView:close          closes the open view; the one write-free way
//                             out of a view, so allowed in one.
//   bundleView:withheld       (B2b) the view's stubs: what the exporter
//                             withheld, at its position. [] outside a view.
//   bundleView:inexact        (B2b) which of the given rows hold a value
//                             accepted on purpose (B1). {} outside a view.
//   bundleView:info           (B2c) the open view's banner: the verdict
//                             reached at import and its date, the keys the
//                             bundle carries, the counts. null outside a view.
//   bundleView:list           (B2e) the finished views, for the project
//                             picker: each id and its view-complete.json.
//   bundleView:delete         (id, B2e) removes a finished view's folder;
//                             denied in a view. Answers codes only.

import { dialog, type BrowserWindow } from 'electron'
import type { GatedIpc } from './gate'
import type { BundleImporter, BundleImportOutcome } from '../services/bundle-import-service'
import type { ImportProgress } from '../../core/bundle-import/import'
import type { BundleViewSession, ViewCloseResult, ViewDeleteResult, ViewOpenResult } from '../services/bundle-view-session'
import type { ListedView } from '../../core/bundle-import/views'
import { getReadonlyDB, viewFiles } from '../../core/db/index'
import { inexactRows, withheldStubs } from '../../core/bundle-import/view-marks'
import { readViewSummary, type ViewSummary } from '../../core/bundle-import/view-summary'
import { VIEW_COMPLETE } from '../../core/bundle-import/import'

export type BundleViewInfo = { id: string; summary: ViewSummary | null }

export type BundleImportResult = BundleImportOutcome | { ok: false; error: 'busy' | 'not-picked' }

export interface BundleViewIpcDeps {
  getMainWindow: () => BrowserWindow | null
  importer: BundleImporter
  session: Pick<BundleViewSession<unknown>, 'open' | 'close' | 'current' | 'list' | 'delete'>
  /** Test seam: the folder dialog. */
  pickFolder?: (win: BrowserWindow | null) => Promise<string | null>
}

async function pickBundleFolder(win: BrowserWindow | null): Promise<string | null> {
  const options = { properties: ['openDirectory' as const] }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
}

export function registerBundleViewIpc(ipc: GatedIpc, deps: BundleViewIpcDeps): void {
  const pick = deps.pickFolder ?? pickBundleFolder
  // Set from the dialog on: a second press while the first is picking is busy too.
  let picking = false
  ipc.handle('bundleView:pickAndImport', async (event): Promise<BundleImportResult> => {
    if (picking || deps.importer.busy()) return { ok: false, error: 'busy' }
    picking = true
    try {
      const source = await pick(deps.getMainWindow())
      if (!source) return { ok: false, error: 'not-picked' }
      const progress = (stage: ImportProgress): void => {
        if (!event.sender.isDestroyed()) event.sender.send('bundleView:progress', { stage })
      }
      return await deps.importer.start(source, progress)
    } finally {
      picking = false
    }
  })
  ipc.handle('bundleView:cancel', async () => ({ ok: await deps.importer.cancel() }))
  ipc.handle('bundleView:open', (_event, id: unknown): ViewOpenResult => deps.session.open(id))
  ipc.handle('bundleView:close', (): ViewCloseResult => deps.session.close())
  // Read once per open view: the view's tables never change.
  const withheld = new WeakMap<object, ReturnType<typeof withheldStubs>>()
  ipc.handle('bundleView:withheld', () => {
    const files = viewFiles()
    if (!files) return { stubs: [], total: 0 }
    let answer = withheld.get(files)
    if (!answer) withheld.set(files, answer = withheldStubs(getReadonlyDB()))
    return answer
  })
  ipc.handle('bundleView:info', (): BundleViewInfo | null => {
    const view = deps.session.current()
    return view ? { id: view.id, summary: readViewSummary(view.dir, VIEW_COMPLETE) } : null
  })
  ipc.handle('bundleView:list', (): ListedView[] => deps.session.list())
  ipc.handle('bundleView:delete', (_event, id: unknown): Promise<ViewDeleteResult> => deps.session.delete(id))
  ipc.handle('bundleView:inexact', (_event, ids: unknown) => viewFiles() ? inexactRows(getReadonlyDB(), ids) : {})
}
