// C3.2(a) PR B1, #315 revision 3: import a bundle folder as a read-only view.
// Opening a view comes in PR B2; this registers the import only.
//
//   bundleView:pickAndImport  folder dialog, then the import in its worker.
//                             Answers the outcome; a refusal names its stage
//                             and reason, anything else is `import-failed`
//                             with no detail.
//   bundleView:cancel         stops the running import; answers once its
//                             folder is gone.
//   bundleView:progress       (push) the stage the import has started.

import { dialog, type BrowserWindow } from 'electron'
import type { GatedIpc } from './gate'
import type { BundleImporter, BundleImportOutcome } from '../services/bundle-import-service'
import type { ImportProgress } from '../../core/bundle-import/import'

export type BundleImportResult = BundleImportOutcome | { ok: false; error: 'busy' | 'not-picked' }

export interface BundleViewIpcDeps {
  getMainWindow: () => BrowserWindow | null
  importer: BundleImporter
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
}
