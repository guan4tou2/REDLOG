// C3.2(a), #315 revision 3: import a bundle as a read-only view, and
// open and close it (PR B2a). The preload exposes only the import until the
// renderer's view screens land (PR B2c).
//
//   bundleView:pickAndImport  ('folder' | 'file') the folder dialog or the
//                             `.redlog` file dialog, then the import in its
//                             worker. The renderer never names a path.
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
//   bundleView:reexportSigners (id, B2d-2) what the re-export dialog offers:
//                             the operators this machine can sign as, with
//                             key fingerprints, the live projects whose mask
//                             words it can use, the defaults, and what stops
//                             this view's re-export before it runs.
//   bundleView:reexport       (id, choice, B2d-2) re-checks the choice, asks
//                             for the output folder, and re-exports the view
//                             in its worker. Answers codes only.
//   bundleView:reexportCancel stops the running re-export; answers once its
//                             folders are gone.

import { dialog, type BrowserWindow, type OpenDialogOptions } from 'electron'
import type { GatedIpc } from './gate'
import type { BundleImporter, BundleImportOutcome } from '../services/bundle-import-service'
import type { ImportProgress } from '../../core/bundle-import/import'
import type { BundleViewSession, ViewCloseResult, ViewDeleteResult, ViewOpenResult } from '../services/bundle-view-session'
import type { ListedView } from '../../core/bundle-import/views'
import { getReadonlyDB, viewFiles } from '../../core/db/index'
import { inexactRows, withheldStubs } from '../../core/bundle-import/view-marks'
import { readViewSummary, type ViewSummary } from '../../core/bundle-import/view-summary'
import { VIEW_COMPLETE } from '../../core/bundle-import/import'
import { reexportPrecheck } from '../../core/bundle-import/reexport'
import { listSigningOperators } from '../../core/signing'
import { keyFingerprint } from '../../core/signer-keys'
import { readConfig } from '../../core/config'
import type { ProjectMeta } from '../../core/project-manager'
import type { BundleReexporter, ReexportOutcome } from '../services/bundle-reexport-service'

export type BundleViewInfo = { id: string; summary: ViewSummary | null }

export type BundleImportResult = BundleImportOutcome | { ok: false; error: 'busy' | 'not-picked' }

/** B2d-2: what the re-export dialog offers for one view. */
export type ReexportChoices = { ok: false; error: 'not-found' } | {
  ok: true
  /** The source is signed throughout: only then is the re-export signed. */
  sourceSigned: boolean
  operators: Array<{ id: string; fingerprint: string }>
  defaultOperatorId: string | null
  /** The live projects whose mask words can be used, most recently opened first. */
  projects: Array<{ id: string; name: string }>
  defaultProjectId: string | null
  /** What stops this re-export before a folder is picked, or null. */
  blocked: 'source-nested' | null
}
/** The operator signs (null: unsigned); the project gives the mask words (null: built-in rules only).
 *  `unsignedAnyway`: the operator ticked "Export unsigned anyway", needed when
 *  the source is signed and this machine holds no key, because the unsigned
 *  re-export then verifies weaker than its source. */
export type ReexportChoice = { operatorId: string | null; maskProjectId: string | null; unsignedAnyway?: boolean }
export type ReexportResult = ReexportOutcome | { ok: false; error: 'not-found' | 'not-picked' | 'signer-invalid' | 'mask-project-invalid' | 'unsigned-not-confirmed' }

export interface ReexportDeps {
  reexporter: BundleReexporter
  /** Folders a re-export may not be written in or under. */
  forbidden: () => string[]
  verifierPath: () => string
  pluginLiterals: () => string[]
  /** The projects index (listProjectEntries): no database is opened. */
  projects: () => ProjectMeta[]
  /** Main-side only: what the renderer is answered stays a code. */
  log?: (line: string) => void
}

export interface BundleViewIpcDeps {
  getMainWindow: () => BrowserWindow | null
  importer: BundleImporter
  session: Pick<BundleViewSession<unknown>, 'open' | 'close' | 'current' | 'list' | 'delete' | 'finished'>
  reexport?: ReexportDeps
  /** Test seam: the folder dialog. */
  pickFolder?: (win: BrowserWindow | null) => Promise<string | null>
  /** Test seam: the `.redlog` file dialog. */
  pickFile?: (win: BrowserWindow | null) => Promise<string | null>
}

async function pickPath(win: BrowserWindow | null, options: OpenDialogOptions): Promise<string | null> {
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
}

const pickBundleFolder = (win: BrowserWindow | null): Promise<string | null> => pickPath(win, { properties: ['openDirectory'] })
// Its own dialog: Windows and Linux cannot offer files and folders in one.
const pickRedlogFile = (win: BrowserWindow | null): Promise<string | null> => pickPath(win, { properties: ['openFile'], filters: [{ name: 'RedLog', extensions: ['redlog'] }] })

export function registerBundleViewIpc(ipc: GatedIpc, deps: BundleViewIpcDeps): void {
  const pick = deps.pickFolder ?? pickBundleFolder
  const pickFile = deps.pickFile ?? pickRedlogFile
  // Set from the dialog on: a second press while the first is picking is busy too.
  let picking = false
  ipc.handle('bundleView:pickAndImport', async (event, from: unknown): Promise<BundleImportResult> => {
    if (picking || deps.importer.busy()) return { ok: false, error: 'busy' }
    picking = true
    try {
      const source = await (from === 'file' ? pickFile : pick)(deps.getMainWindow())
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
  if (deps.reexport) registerReexport(ipc, deps, deps.reexport, pick)
}

/** The live projects, most recently opened first: archived ones have no mask
 *  words of their own to offer. */
function liveProjects(r: ReexportDeps): ProjectMeta[] {
  return r.projects().filter((p) => p.archivedAt === undefined).sort((a, b) => b.lastOpened - a.lastOpened)
}

function signers(): Array<{ id: string; fingerprint: string }> {
  return listSigningOperators().map((o) => ({ id: o.operatorId, fingerprint: keyFingerprint(o.publicKey) }))
}

/** The name a project on this machine gives `operatorId` in its config.yaml,
 *  most recently opened first, or the id when none does. */
function operatorName(operatorId: string, projects: ProjectMeta[]): string {
  for (const p of projects) {
    const read = readConfig(p.path)
    if (read.kind !== 'ok' || read.config.operator.id !== operatorId) continue
    const name = read.config.operator.name
    if (typeof name === 'string' && name.trim().length > 0 && name.length <= 128 && !/[\u0000-\u001f\u007f]/.test(name)) return name.trim()
  }
  return operatorId
}

function choicesFor(dir: string, r: ReexportDeps): Extract<ReexportChoices, { ok: true }> {
  const summary = readViewSummary(dir, VIEW_COMPLETE)
  const sourceSigned = summary?.category === 'verified' || summary?.category === 'keyChangeUnendorsed'
  const operators = signers()
  const projects = liveProjects(r)
  const latest = projects[0]
  // The default signer is the operator of the most recently opened project,
  // read from its config.yaml, when this machine holds that key.
  const read = latest ? readConfig(latest.path) : null
  const latestOperator = read && read.kind !== 'invalid' ? read.config.operator.id : null
  return {
    ok: true, sourceSigned, operators,
    defaultOperatorId: operators.some((o) => o.id === latestOperator) ? latestOperator : null,
    projects: projects.map((p) => ({ id: p.id, name: p.name })),
    defaultProjectId: latest?.id ?? null,
    blocked: reexportPrecheck(dir),
  }
}

function registerReexport(ipc: GatedIpc, deps: BundleViewIpcDeps, r: ReexportDeps, pick: (win: BrowserWindow | null) => Promise<string | null>): void {
  let picking = false
  ipc.handle('bundleView:reexportSigners', (_event, id: unknown): ReexportChoices => {
    const view = deps.session.finished(id)
    return view ? choicesFor(view.dir, r) : { ok: false, error: 'not-found' }
  })
  ipc.handle('bundleView:reexport', async (_event, id: unknown, choice: unknown): Promise<ReexportResult> => {
    if (picking || r.reexporter.busy()) return { ok: false, error: 'busy' }
    const view = deps.session.finished(id)
    if (!view) return { ok: false, error: 'not-found' }
    // Everything the renderer sent is checked again here.
    const c = (choice && typeof choice === 'object' ? choice : {}) as Record<string, unknown>
    const offered = choicesFor(view.dir, r)
    if (offered.blocked) return { ok: false, error: offered.blocked }
    let signer: { operatorId: string; operatorName: string } | null = null
    if (offered.sourceSigned && offered.operators.length > 0) {
      if (typeof c.operatorId !== 'string' || !offered.operators.some((o) => o.id === c.operatorId)) return { ok: false, error: 'signer-invalid' }
      signer = { operatorId: c.operatorId, operatorName: operatorName(c.operatorId, liveProjects(r)) }
    } else if (c.operatorId !== null) return { ok: false, error: 'signer-invalid' }
    // A signed source re-exported unsigned verifies as not authenticated,
    // weaker than its own verdict: only on the operator's explicit tick.
    else if (offered.sourceSigned && c.unsignedAnyway !== true) return { ok: false, error: 'unsigned-not-confirmed' }
    let maskWords: string[] = []
    if (c.maskProjectId !== null) {
      const project = liveProjects(r).find((p) => p.id === c.maskProjectId)
      const read = project ? readConfig(project.path) : null
      // No config.yaml is the defaults (no mask words); a file that cannot be read is refused.
      if (!read || read.kind === 'invalid') return { ok: false, error: 'mask-project-invalid' }
      maskWords = read.config.redaction.denylist.filter((w): w is string => typeof w === 'string' && w.length > 0)
    }
    // A build without its verifier cannot ship a checkable bundle. The paths
    // tried are logged here and never sent to the renderer.
    let verifierPath: string
    try { verifierPath = r.verifierPath() } catch (e) {
      r.log?.(`[bundle-view] re-export: ${(e as Error).message}`)
      return { ok: false, error: 'reexport-failed' }
    }
    picking = true
    let outRoot: string | null
    try { outRoot = await pick(deps.getMainWindow()) } finally { picking = false }
    if (!outRoot) return { ok: false, error: 'not-picked' }
    // Between the pick and here the view may have gone.
    if (!deps.session.finished(id)) return { ok: false, error: 'not-found' }
    return r.reexporter.start({
      // Every project folder the index names, archived ones too, as well as
      // the app's own roots: a re-export is never written into evidence.
      viewDir: view.dir, outRoot, forbidden: [...r.forbidden(), ...r.projects().map((p) => p.path)], signer,
      denylist: [...maskWords, ...r.pluginLiterals()], verifierPath,
    })
  })
  ipc.handle('bundleView:reexportCancel', async () => ({ ok: await r.reexporter.cancel() }))
}
