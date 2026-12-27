import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { DotsThree, MagnifyingGlass, Plus } from '@phosphor-icons/react'
import { matchesQuery } from '../lib/textQuery'
import { SectionLabel } from './SectionLabel'
import { useI18n } from '../i18n'
import { formatFreshness, formatDate, formatSize } from '../lib/time'
import { confirm, confirmChainImpact } from './ConfirmDialog'
import { dismissToast, toast, UNDO_MS } from './Toast'
import { runMutation } from '../lib/mutation'
import { Button, FIELD_FOCUS_RING } from './Button'
import { StagedLoading } from './Feedback'
import { IconButton } from './IconButton'
import { ProjectActions } from './ProjectActions'
import { ProjectStorageStatus } from './ProjectStorageStatus'
import { LocalPath } from './LocalPath'
import { useReadState } from '../lib/readState'
import { useTick } from '../lib/useTick'
import { CreateProjectModal } from './CreateProjectModal'
import { ImportBundleModal } from './ImportBundleModal'
import { BundleViewsList } from './BundleViewsList'
import { isComposing } from '../lib/ime'
import { openFailure } from '../lib/openFailure'
import { recoverySummary } from '../lib/recoverySummary'
import { PROJECT_NAME_MAX } from '../../../core/project-name'
import type { ProjectMeta, ProjectScopeSummary } from '../../../preload/api-contract'

type Translate = (key: string, vars?: Record<string, string | number>) => string

// Measure the panel's usable width so this also responds to the app's CSS zoom.
const ROW_GRID = 'grid min-h-[var(--row-h)] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-[var(--gap)] gap-y-1 rounded-lg border px-[var(--gap)] py-[calc(var(--gap)/2)] @min-[40rem]:grid-cols-[minmax(0,1fr)_auto_auto]'
const ROW_META = 'col-span-2 row-start-2 flex flex-wrap items-center gap-x-3 gap-y-1 @min-[40rem]:col-span-1 @min-[40rem]:col-start-2 @min-[40rem]:row-start-1'
/** How long an open waits for the database check before the picker says so. */
const CHECK_SHOWN_MS = 400
const ROW_ACTIONS = 'col-start-2 row-start-1 justify-self-end @min-[40rem]:col-start-3'

/** What the picker shows for one project's scope (Spec 068 US2). `undefined`
 *  means the answer has not arrived: the badge is BLANK then, never "not set".
 *  "Not set" is a neutral fact, not an alarm — an empty scope is the normal
 *  state at project start — so it is the quietest of the three: no fill and no
 *  border, where a count has a border. "Unknown" (the read failed) keeps a
 *  border so it does not read as "not set"; the words differ as well.
 *  Declared at module scope: a component defined inside ProjectPicker would
 *  remount every row on every keystroke in the search box. */
function ScopeBadge({ summary, t }: { summary: ProjectScopeSummary | undefined; t: Translate }): JSX.Element | null {
  if (!summary) return null
  const base = 'shrink-0 rounded border px-1.5 py-0.5 text-xs font-mono'
  if (summary.state === 'set') {
    return <span data-testid="project-scope-badge" data-state="set" className={`${base} border-redlog-border text-redlog-text-dim`}>{t(summary.count === 1 ? 'project.scope.one' : 'project.scope.many', { count: summary.count })}</span>
  }
  if (summary.state === 'unset') {
    return <span data-testid="project-scope-badge" data-state="unset" title={t('project.scope.unsetWhy')} className={`${base} border-transparent text-redlog-text-faint`}>{t('project.scope.unset')}</span>
  }
  return <span data-testid="project-scope-badge" data-state="unknown" title={t('project.scope.unknownWhy')} className={`${base} border-redlog-border text-redlog-text-faint`}>{t('project.scope.unknown')}</span>
}

/** One entry of the query answer, trusted only if it is one of the three
 *  states. Anything else (a stale preload, a bad entry) is "unknown" — it must
 *  not read as "not set". */
function summaryFor(answer: Record<string, ProjectScopeSummary> | null, id: string): ProjectScopeSummary {
  const s = answer?.[id]
  if (s?.state === 'set' && Number.isInteger(s.count) && s.count > 0) return s
  if (s?.state === 'unset') return s
  return { state: 'unknown' }
}

// Kept by this window only. Never persist a query or a project name.
// `offset` is how far the opened row's top sat below the top of the visible
// list, in layout pixels (before the app's CSS zoom).
export type PickerPosition = { id: string; offset: number; rowHeight: number }

interface ProjectPickerProps {
  position?: { current: PickerPosition | null }
  onProjectOpen: (project: { id: string; name: string; readOnly?: boolean; bundleView?: true }) => void
  /** Opened over a project that stays open (UI v2 spec §10.3): the current
   *  project's row carries its recording state, and choosing a row hands it
   *  to the caller's leave flow instead of opening it here. Project actions
   *  and "new project" stay on the full picker, where nothing is open. */
  switching?: { currentId: string; currentState: string; onSwitch: (target: { id: string; name: string }) => void }
}

export default function ProjectPicker({ onProjectOpen, position, switching }: ProjectPickerProps): JSX.Element {
  // The list is a read that can be pending, empty, or fail — three different
  // screens (#298). `projects` is what is known; `listRead.phase` says how far
  // to trust it. A failed refresh keeps the last known list.
  // The whole UI runs on the preload bridge. If it's missing (e.g. the page was
  // opened in a plain browser instead of the RedLog app), every button silently
  // no-ops — so detect it and say so instead of dying quietly.
  const bridgeMissing = typeof window.redlog === 'undefined'
  const { state: listRead, retry: retryList, update: updateList } = useReadState(
    () => window.redlog.project.list(),
    !bridgeMissing
  )
  const projects: ProjectMeta[] = listRead.value ?? []
  const listFailed = listRead.phase === 'failed'
  const { state: recoveryRead, retry: recheckRecovery } = useReadState(
    () => window.redlog.project.canRestoreIndex(),
    !bridgeMissing && listFailed && typeof window.redlog.project.canRestoreIndex === 'function',
    [listFailed]
  )
  const canRestore = recoveryRead.phase === 'loaded' && recoveryRead.value === true
  const nameCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of projects) counts.set(p.name, (counts.get(p.name) ?? 0) + 1)
    return counts
  }, [projects])
  // Folder IDs stay unique and do not expose the user's home directory.
  const projectLabel = (p: ProjectMeta): string => (nameCounts.get(p.name) ?? 0) > 1 ? `${p.name} (${p.id})` : p.name
  // Scope badges. A separate read that starts once the list has loaded
  // so it can never delay the first paint of the list
  // (FR-018). Answers are looked up by project id.
  const { state: scopeRead } = useReadState(
    () => window.redlog.project.scopeSummaries(),
    !bridgeMissing && listRead.phase === 'loaded',
    [listRead.phase]
  )
  // Where projects live. Optional: an older main without the call, or a
  // failed read, simply leaves the line out.
  const { state: rootRead } = useReadState(
    async () => (typeof window.redlog.project.root === 'function' ? await window.redlog.project.root() : null),
    !bridgeMissing
  )
  const root = rootRead.phase === 'loaded' && typeof rootRead.value === 'string' ? rootRead.value : null
  const scopeFor = (id: string): ProjectScopeSummary | undefined =>
    scopeRead.phase === 'loaded' ? summaryFor(scopeRead.value, id)
    : scopeRead.phase === 'failed' ? { state: 'unknown' }
    : undefined
  const setProjects = (fn: (prev: ProjectMeta[]) => ProjectMeta[]): void => updateList((prev) => fn(prev ?? []))
  const [createOpen, setCreateOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  // #175: read when the dialog opens, so it is the project opened last as of
  // now. Optional on the bridge: an older preload simply offers nothing.
  const [inheritable, setInheritable] = useState<Awaited<ReturnType<typeof window.redlog.project.inheritableScope>>>(null)
  useEffect(() => {
    if (!createOpen) return
    let live = true
    void window.redlog.project.inheritableScope?.().then((v) => { if (live) setInheritable(v ?? null) }, () => { if (live) setInheritable(null) })
    return () => { live = false }
  }, [createOpen])
  const [restoringIndex, setRestoringIndex] = useState(false)
  // Spec 073 FR-038, FR-039: one backup or restore at a time; the folder
  // dialog and the copy both run in main, so the picker only says it is busy.
  const [dataTask, setDataTask] = useState<{ kind: 'backup' | 'recover'; name: string } | { kind: 'restore' } | null>(null)
  const restorePending = useRef(false)
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(() => position?.current?.id ?? null)
  const [opening, setOpening] = useState<string | null>(null)
  const openPending = useRef(false)
  // Spec 073 FR-039a: the database check the open waits for, as main reports
  // it. Shown only once it has taken CHECK_SHOWN_MS, so a small database
  // opens without a flash; the elapsed time counts from the open.
  const [check, setCheck] = useState<{ id: string; phase: 'checking' | 'repairing'; bytes: number } | null>(null)
  const [checkStarted, setCheckStarted] = useState(0)
  const now = useTick(250, !!opening)
  const [cancelPending, setCancelPending] = useState(false)
  useEffect(() => window.redlog.project.onOpenCheck?.((progress) => setCheck(progress)), [])
  useEffect(() => {
    if (!opening) { setCheck(null); setCancelPending(false); return }
    setCheckStarted(Date.now())
  }, [opening])
  const checkShown = check && check.id === opening && now - checkStarted >= CHECK_SHOWN_MS ? check : null
  const labelOf = (id: string): string => { const p = projects.find((q) => q.id === id); return p ? projectLabel(p) : id }
  async function handleCancelOpen(): Promise<void> {
    setCancelPending(true)
    try { await window.redlog.project.cancelOpen() } catch { setCancelPending(false) }
  }
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renamingPending, setRenamingPending] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const searchRef = useRef<HTMLInputElement | null>(null)
  const createRef = useRef<HTMLButtonElement>(null)
  const [actions, setActions] = useState<{ project: ProjectMeta; trigger: HTMLButtonElement } | null>(null)
  const closeActions = useCallback(() => setActions(null), [])
  // Where the list was when the menu opened. A scroll event can arrive a
  // frame or more after the scroll itself (a keyboard move, a restore), so
  // only an actual change of position closes the menu.
  const actionsScrollTop = useRef(0)
  const [renamed, setRenamed] = useState<{ id: string; name: string } | null>(null)
  const showRenamed = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!renamed) return
    const timer = setTimeout(() => {
      if (document.activeElement !== showRenamed.current) setRenamed(null)
    }, UNDO_MS)
    return () => clearTimeout(timer)
  }, [renamed])
  function startRename(project: ProjectMeta): void {
    setRenamed(null)
    setSelectedId(project.id)
    setRenameValue(project.name)
    setRenamingId(project.id)
  }
  function showActions(project: ProjectMeta, trigger: HTMLButtonElement): void {
    if (trigger.disabled) return
    setSelectedId(project.id)
    actionsScrollTop.current = listRef.current?.scrollTop ?? 0
    setActions({ project, trigger })
  }
  const recoveringList = useRef(false)
  useEffect(() => {
    if (listRead.phase === 'failed') recoveringList.current = true
    if (listRead.phase === 'loaded' && recoveringList.current) {
      recoveringList.current = false
      if (document.activeElement === document.body) (searchRef.current ?? createRef.current)?.focus()
    }
  }, [listRead.phase])
  const listRef = useRef<HTMLDivElement | null>(null)
  const { t } = useI18n()

  // The name button only exists again after the editor unmounts. Don't
  // move focus back if the user already tabbed or clicked away while saving.
  const renameInput = useRef<HTMLInputElement>(null)
  const returnToRow = useRef<string | null>(null)
  function finishRename(id: string): void {
    if (document.activeElement === renameInput.current) returnToRow.current = id
    setRenamingId(null)
  }
  useLayoutEffect(() => {
    const id = returnToRow.current
    if (renamingId !== null || id === null) return
    returnToRow.current = null
    const row = listRef.current?.querySelector<HTMLElement>(`[data-project-row="${CSS.escape(id)}"]`)
    // The new name may no longer match the search.
    ;(row ?? searchRef.current)?.focus()
  }, [renamingId])

  async function handleRenameCommit(id: string): Promise<void> {
    if (renamingPending) return
    const name = renameValue.trim()
    const orig = projects.find((p) => p.id === id)?.name
    if (!name || name === orig) { finishRename(id); return }
    setRenamingPending(true)
    try {
      const res = await window.redlog.project.rename(id, name)
      if (res.ok) {
        dismissToast(`rename:${id}`)
        const saved = res.name ?? name
        setProjects((prev) => prev.map(p => p.id === id ? { ...p, name: saved } : p))
        finishRename(id)
        if (!matchesQuery(saved, search)) setRenamed({ id, name: saved })
        return
      }
    } catch { /* Use the same recovery cue as a refused rename. */ }
    finally { setRenamingPending(false) }
    toast(t('project.renameFailed'), { type: 'error', key: `rename:${id}` })
  }

  async function handleRestoreIndex(): Promise<void> {
    if (restorePending.current) return
    restorePending.current = true
    try {
      if (!await confirm(t('project.restoreIndexTitle'), t('project.restoreIndexDesc'))) return
      setRestoringIndex(true)
      if (await window.redlog.project.restoreIndex()) {
        retryList()
        return
      }
    } catch { /* Return to the list error. */ }
    finally {
      restorePending.current = false
      setRestoringIndex(false)
    }
    recheckRecovery()
    toast(t('project.restoreIndexFailed'), { type: 'error' })
  }

  async function handleOpen(id: string): Promise<void> {
    if (openPending.current || listFailed) return
    if (switching) { switching.onSwitch({ id, name: labelOf(id) }); return }
    openPending.current = true
    setOpening(id)
    try {
      const project = await window.redlog.project.open(id)
      if (project && 'cancelled' in project) {
        const name = labelOf(id)
        toast(t('project.openCancelled', { name }), { type: 'info', why: project.repaired ? t('project.openCancelledRepaired') : t('project.openCancelledWhy') })
      } else if (project) {
        if (position) position.current = { id, offset: rowOffset(id), rowHeight: estimate.current }
        onProjectOpen({ id: project.id, name: project.name, readOnly: project.readOnly === true })
      }
      else toast(t('project.openMissing'), { type: 'error', why: t('project.openMissingWhy') })
    } catch (e) {
      const message = String((e as Error)?.message ?? e)
      toast(t('project.openFailedTitle'), { type: 'error', ...openFailure(message, t) })
    } finally {
      openPending.current = false
      setOpening(null)
    }
  }

  async function handleDelete(id: string, trigger: HTMLButtonElement): Promise<void> {
    const project = projects.find((p) => p.id === id)
    if (!project || listFailed) return
    // §5.5 level 3. This destroys the SHA-256 chain, the screenshots, the
    // session recordings and the OpenTimestamps receipts, and the receipts in
    // particular cannot be regenerated at any price.
    const ok = await confirmChainImpact({
      title: t('confirm.deleteProject'),
      message: t('confirm.deleteProjectDesc', { name: projectLabel(project) }),
      confirmLabel: t('confirm.deleteProjectConfirm'),
      consequences: [
        t('confirm.deleteProjectChain'),
        t('confirm.deleteProjectMedia'),
        t('confirm.deleteProjectAnchors')
      ],
      requireTyped: project.name
    })
    if (!ok) return
    // The row goes only when main says the project is gone; on a refusal or a
    // throw (a locked file) it is still on disk and still listed.
    const res = await runMutation(() => window.redlog.project.delete(id), {
      failed: t('project.deleteFailed'),
      isFailure: (deleted) => deleted !== true
    })
    if (res.ok) {
      const active = document.activeElement
      setRenamed(prev => prev?.id === id ? null : prev)
      restoreAfterDelete.current = active === document.body || active === trigger
      setProjects((prev) => prev.filter((p) => p.id !== id))
    }
  }

  // Spec 073 FR-038. A backup touches nothing in the project; main asks for
  // the folder and refuses an open project.
  async function handleBackup(project: ProjectMeta): Promise<void> {
    if (listFailed || dataTask) return
    setDataTask({ kind: 'backup', name: projectLabel(project) })
    try {
      const res = await runMutation(() => window.redlog.project.backup(project.id), {
        failed: t('project.backupFailed'),
        // A refusal has a reason, toasted below with it; only a throw is toasted here.
        isFailure: () => false
      })
      if (!res.ok) return
      const r = res.value
      if (r.ok) toast(t('project.backupDone', { name: projectLabel(project) }), { type: 'success', why: r.path })
      else if (r.reason !== 'cancelled') toast(t('project.backupFailed'), { type: 'error', why: backupWhy(r.reason), detail: r.detail })
    } finally { setDataTask(null) }
  }

  // Spec 073 FR-039a. Recovery only reads the project; the copy is a backup
  // folder, which "Restore from backup" makes a project.
  async function handleRecover(project: ProjectMeta): Promise<void> {
    if (listFailed || dataTask) return
    setDataTask({ kind: 'recover', name: projectLabel(project) })
    try {
      const res = await runMutation(() => window.redlog.project.recover(project.id), {
        failed: t('project.recoverFailed'),
        isFailure: () => false
      })
      if (!res.ok) return
      const r = res.value
      if (r.ok) toast(t('project.recoverDone', { name: projectLabel(project) }), { type: 'success', why: recoverySummary(r.report, t), detail: r.path })
      else if (r.reason !== 'cancelled') toast(t('project.recoverFailed'), { type: 'error', why: backupWhy(r.reason), detail: r.detail })
    } finally { setDataTask(null) }
  }

  // Spec 073 FR-039. A restore lands in a new folder and adds a row; it never
  // replaces one.
  async function handleRestoreBackup(): Promise<void> {
    if (listFailed || dataTask) return
    setDataTask({ kind: 'restore' })
    try {
      const res = await runMutation(() => window.redlog.project.restore(), {
        failed: t('project.restoreFailed'),
        isFailure: () => false
      })
      if (!res.ok) return
      const r = res.value
      if (r.ok) {
        // Spec 073 FR-039: say when this computer's key now signs new rows.
        const why = r.signingKey?.kind === 'added' ? t('project.restoreKeyAdded', { path: r.path, fingerprint: r.signingKey.fingerprint }) : r.path
        toast(t('project.restoreDone', { name: r.project.name }), { type: 'success', why })
        retryList()
        setSelectedId(r.project.id)
      } else if (r.reason !== 'cancelled') toast(t('project.restoreFailed'), { type: 'error', why: backupWhy(r.reason), detail: r.detail })
    } finally { setDataTask(null) }
  }
  function backupWhy(reason: string): string | undefined {
    const known = ['open', 'no-database', 'no-space', 'space-unknown', 'exists', 'not-a-backup', 'format-newer',
      'engagement-exists', 'folder-exists', 'hash-mismatch', 'signing-key-failed', 'schema-unreadable']
    return known.includes(reason) ? t(`project.backupWhy.${reason}`) : undefined
  }

  // Spec 073 FR-031: archive and unarchive are reversible and touch no
  // evidence, so they ask nothing; the row says which state it is in.
  async function handleArchive(project: ProjectMeta): Promise<void> {
    if (listFailed) return
    const archived = project.archivedAt !== undefined
    const res = await runMutation(() => archived ? window.redlog.project.unarchive(project.id) : window.redlog.project.archive(project.id), {
      failed: t(archived ? 'project.unarchiveFailed' : 'project.archiveFailed'),
      isFailure: (updated) => !updated
    })
    if (res.ok && res.value) {
      const updated = res.value
      setProjects((prev) => prev.map((p) => p.id === updated.id ? { ...p, archivedAt: updated.archivedAt } : p))
    }
  }

  const restoreAfterDelete = useRef(false)
  useLayoutEffect(() => {
    if (!restoreAfterDelete.current) return
    restoreAfterDelete.current = false
    ;(searchRef.current ?? createRef.current)?.focus()
  }, [projects])

  const hasRecent = projects.length > 0
  const searching = search.trim() !== ''
  const filtered = useMemo(() => search.trim() ? projects.filter(p => matchesQuery(p.name, search)) : projects, [projects, search])
  const today = formatDate(Date.now())
  // Stitch 01: one row is always selected — the first match unless the
  // operator moved it — and Enter opens the selected row, from the list or
  // from the search box. A single click opens the row.
  const selected = filtered.find((p) => p.id === selectedId) ?? filtered[0] ?? null
  const selectedIndex = selected ? filtered.indexOf(selected) : -1
  // Keep ordinary lists in normal flow. For larger lists retain the current
  // keyboard target and any editor, even when scrolled far out of view.
  const windowed = filtered.length > 50
  const [focusedRow, setFocusedRow] = useState<number | null>(null)
  const editing = renamingId === null ? -1 : filtered.findIndex(p => p.id === renamingId)
  const estimate = useRef(position?.current?.rowHeight ?? 44)
  const rows = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    enabled: windowed,
    count: windowed ? filtered.length : 0,
    getScrollElement: () => listRef.current,
    getItemKey: useCallback((index: number) => filtered[index].id, [filtered]),
    estimateSize: () => estimate.current,
    overscan: 4, gap: 4, paddingStart: 4, paddingEnd: 4,
    rangeExtractor: range => {
      const indices = new Set(defaultRangeExtractor(range))
      for (const i of [0, selectedIndex, editing, focusedRow]) {
        if (i !== null && i >= 0 && i < range.count) indices.add(i)
      }
      return [...indices].sort((a, b) => a - b)
    }
  })
  const visibleRows = windowed ? rows.getVirtualItems() : filtered.map((_, index) => ({ index, start: 0 }))
  const measuring = windowed && visibleRows.length > 0
  // Where a row's top sits below the top of the visible list, in layout pixels.
  // getBoundingClientRect() is in zoomed pixels and scrollTop is not.
  const topInList = (list: HTMLElement, row: Element): number =>
    (row.getBoundingClientRect().top - list.getBoundingClientRect().top) / (parseFloat(getComputedStyle(document.body).zoom) || 1)
  function rowOffset(id: string): number {
    const list = listRef.current
    const index = filtered.findIndex(p => p.id === id)
    const row = index < 0 ? null : list?.querySelector(`[role=option][data-index="${index}"]`)
    return list && row ? topInList(list, row) : 0
  }
  // Holds the returned-to row in place until the operator scrolls, types or
  // points (see below). Released on unmount.
  const releaseReturn = useRef<(() => void) | null>(null)
  useEffect(() => () => releaseReturn.current?.(), [])
  useLayoutEffect(() => {
    const list = listRef.current
    const previous = position?.current
    if (!list || !position || !previous || listRead.phase !== 'loaded' || (windowed && !measuring)) return
    position.current = null
    if (selected?.id !== previous.id || document.activeElement !== document.body) return
    const option = list.querySelector<HTMLElement>('[aria-selected=true]')
    const name = option?.querySelector<HTMLElement>('[data-project-row]')
    if (!option || !name) return
    name.focus({ preventScroll: true })
    const restore = (): void => {
      if (document.activeElement !== name) { release(); return }
      // A more recent lastOpened can move this project to the top.
      list.scrollTop = selectedIndex === 0 ? 0 : list.scrollTop + topInList(list, option) - previous.offset
      option.scrollIntoView?.({ block: 'nearest' })
    }
    // The layout keeps changing after this first pass. The virtualizer
    // measures the mounted rows over the next frames and the scroll range
    // grows in steps; the scope badges arrive in a separate read after the
    // list (FR-018) and make every row taller. Each change moves the row, so
    // restore again after every resize of the list, its content or the row,
    // until the operator scrolls, types or points. A fixed two frames left the
    // list short of the row on a machine drawing at 15 to 20 frames a second.
    const observer = new ResizeObserver(restore)
    const stop = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const
    function release(): void {
      observer.disconnect()
      for (const type of stop) document.removeEventListener(type, release, true)
      if (releaseReturn.current === release) releaseReturn.current = null
    }
    releaseReturn.current?.()
    releaseReturn.current = release
    restore()
    observer.observe(list)
    observer.observe(option)
    if (windowed && list.firstElementChild) observer.observe(list.firstElementChild)
    for (const type of stop) document.addEventListener(type, release, true)
  }, [listRead.phase, measuring, position, selected, selectedIndex, windowed])
  useLayoutEffect(() => {
    const list = listRef.current
    if (!measuring || !list) return
    // At narrow widths a row wraps. Re-estimate unmounted rows from a
    // representative sample in layout pixels (before the app's CSS zoom).
    let width = 0
    const observer = new ResizeObserver(() => {
      const sizes = Array.from(list.querySelectorAll<HTMLElement>('[role=option]'), el => el.offsetHeight).sort((a, b) => a - b)
      if (!sizes.length) return
      const height = sizes[Math.floor(sizes.length / 2)]
      if (width === list.clientWidth && estimate.current === height) return
      width = list.clientWidth
      estimate.current = height
      rows.measure()
    })
    observer.observe(list)
    // Fonts and the asynchronous badges can change row height without
    // resizing the scrollport. Keep the first row as a stable probe.
    const first = list.querySelector('[role=option]')
    if (first) observer.observe(first)
    return () => observer.disconnect()
  }, [rows, measuring, filtered])
  const focusAfterMove = useRef(false)
  // Leave a manually scrolled list alone until the query changes.
  useLayoutEffect(() => {
    if (searchRef.current === document.activeElement) {
      listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [search])
  useLayoutEffect(() => {
    if (!focusAfterMove.current || !selected) return
    const row = listRef.current?.querySelector<HTMLElement>('[aria-selected=true] [data-project-row]')
    if (!row) return
    focusAfterMove.current = false
    // The focus scroll brings only the name into view, and at a fractional zoom
    // it can stop a fraction of a pixel short; scroll the whole row instead.
    row.focus({ preventScroll: true })
    row.closest('[role=option]')?.scrollIntoView?.({ block: 'nearest' })
  }, [selected, renamed, measuring])
  const move = (step: number): void => {
    if (filtered.length === 0) return
    const next = filtered[(selectedIndex + step + filtered.length) % filtered.length]
    focusAfterMove.current = next !== selected
    setSelectedId(next.id)
  }
  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return }
    // Rename and the row's own buttons keep their keys.
    if (e.target instanceof HTMLInputElement || (e.target instanceof HTMLButtonElement && !e.target.hasAttribute('data-project-row'))) return
    if (isComposing(e) || !selected || listFailed || opening || renamingId) return
    if (e.key === 'F2') { if (!switching) { e.preventDefault(); startRename(selected) } }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      const trigger = e.currentTarget.querySelector<HTMLButtonElement>('[aria-selected=true] [data-project-actions]')
      if (trigger) showActions(selected, trigger)
    }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
    else if (e.key === 'Enter') { e.preventDefault(); openVisibleSelection() }
  }
  // In the search box the arrows stay with the text. Enter opens the selected
  // match, never one the operator cannot see; an Enter that confirms an
  // input-method composition is not an Enter.
  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== 'Enter' || isComposing(e)) return
    e.preventDefault()
    if (!e.repeat && searching) openVisibleSelection()
  }
  function openVisibleSelection(): void {
    if (!selected) return
    const list = listRef.current
    const current = list?.querySelector<HTMLElement>('[aria-selected=true] [data-project-row]')
    if (!list || !current) return
    const bounds = list.getBoundingClientRect()
    const name = current.getBoundingClientRect()
    // Allow half a pixel of rounding at fractional zoom.
    if (bounds.height && (name.top < Math.max(0, bounds.top) - 0.5 || name.bottom > Math.min(innerHeight, bounds.bottom) + 0.5)) {
      current.scrollIntoView({ block: 'center' })
      return
    }
    void handleOpen(selected.id)
  }
  const listStatus: 'loading' | 'empty' | 'failed' | null = bridgeMissing ? null
    : listRead.phase === 'failed' ? 'failed'
    : listRead.phase === 'loading' ? (hasRecent ? null : 'loading')
    : hasRecent ? null : 'empty'
  // A query that no longer matches the selected row moves the selection to the
  // first match, so the highlight is always on something Enter would open.
  useEffect(() => {
    if (listRead.phase === 'loaded' && selectedId && !filtered.some(p => p.id === selectedId)) setSelectedId(null)
  }, [filtered, listRead.phase, selectedId])

  return (
    <div className="h-full flex flex-col bg-redlog-bg text-redlog-text" data-testid="project-picker">
      <div inert={createOpen} className="flex-1 min-h-0 flex flex-col">
      {/* Draggable title bar zone */}
      {!switching && <div
        className="h-10 shrink-0"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      />}
      {/* The panel is as tall as its content, up to the window: past that the
          list scrolls inside it, so it shows as many rows as fit. */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-[clamp(0.5rem,2vh,2.5rem)] flex flex-col" style={{ justifyContent: 'safe center' }}>
      <div className="w-full max-w-[740px] mx-auto @container min-h-0 overflow-y-auto bg-redlog-surface border border-redlog-border rounded-xl px-6 py-4 shadow-2xl flex flex-col">
        {bridgeMissing && <p role="alert" className="mb-3 text-redlog-danger text-xs">{t('project.bridgeMissing')}</p>}
        <div className={listStatus === 'empty' ? 'flex flex-col items-center gap-3 py-4' : 'flex flex-wrap items-center justify-between gap-3 pb-3 mb-3 border-b border-redlog-border-subtle'}>
          {listStatus === 'empty' ? (
            <p data-testid="project-list-status" data-state="empty" className="text-sm text-redlog-text-dim">{t('project.listEmpty')}</p>
          ) : <div className="flex items-center gap-2.5">
            <SectionLabel>{t('project.recent')}</SectionLabel>
            {listRead.phase === 'loaded' && <span data-testid="project-search-count" role="status" className="px-2 py-0.5 text-xs font-mono font-bold rounded bg-redlog-elevated border border-redlog-border">{searching ? `${filtered.length} / ${projects.length}` : filtered.length}</span>}
          </div>}
          {!switching && <Button ref={createRef} level={listFailed ? 'quiet' : 'primary'} data-testid="project-new" disabled={bridgeMissing || listFailed || !!opening} onClick={() => setCreateOpen(true)}>
            <Plus size={14} aria-hidden />{t('project.newTitle')}
          </Button>}
        </div>
        {dataTask && <p data-testid="project-data-task" role="status" className="mb-3 text-xs text-redlog-text-dim [overflow-wrap:anywhere]">
          {dataTask.kind === 'backup' ? t('project.backingUp', { name: dataTask.name })
            : dataTask.kind === 'recover' ? t('project.recovering', { name: dataTask.name }) : t('project.restoring')}
        </p>}
        {checkShown && <div data-testid="project-open-check" data-phase={checkShown.phase} className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded border border-redlog-border-subtle bg-redlog-elevated px-3 py-2">
          <div className="min-w-0 flex-1 text-xs text-redlog-text-dim [overflow-wrap:anywhere]">
            <p role="status">{checkShown.phase === 'repairing'
              ? t('project.openRepairing', { name: labelOf(checkShown.id), size: formatSize(checkShown.bytes) })
              : t('project.openChecking', { name: labelOf(checkShown.id), size: formatSize(checkShown.bytes) })}</p>
            <p>{checkShown.phase === 'repairing' ? t('project.openRepairingNote') : t('project.openCheckingNote')}</p>
          </div>
          <div className="flex items-center gap-3">
            <span role="timer" data-testid="project-open-check-elapsed" className="text-xs text-redlog-text-dim tabular-nums">{t('project.openCheckElapsed', { seconds: Math.max(0, Math.floor((now - checkStarted) / 1000)) })}</span>
            {checkShown.phase === 'checking' && <Button level="quiet" size="compact" data-testid="project-open-cancel" disabled={cancelPending} onClick={() => void handleCancelOpen()}>
              {cancelPending ? t('project.openCancelling') : t('common.cancel')}
            </Button>}
          </div>
        </div>}
        {hasRecent && <div className="relative mb-3">
          <MagnifyingGlass size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-redlog-text-faint" />
          <input ref={searchRef} type="search" data-testid="project-search" aria-label={t('project.search')} placeholder={t('project.searchPlaceholder')} value={search} onChange={e => setSearch(e.target.value)} onKeyDown={onSearchKeyDown}
            className={`w-full bg-redlog-elevated border border-redlog-border rounded pl-9 pr-3.5 h-[var(--control-h)] font-mono text-xs text-redlog-text placeholder-redlog-muted focus:border-redlog-accent ${FIELD_FOCUS_RING}`} />
        </div>}
        <div ref={listRef} role="listbox" hidden={listStatus === 'empty'} aria-label={t('project.recent')} data-testid="project-list"
          className={`min-h-16 empty:min-h-0 overflow-y-auto pr-1 ${windowed ? 'relative' : 'space-y-1 py-1'}`}
          aria-busy={!!opening || renamingPending || listStatus === 'loading'} onKeyDown={onListKeyDown}
          onScroll={actions ? e => { if (Math.abs(e.currentTarget.scrollTop - actionsScrollTop.current) > 0.5) closeActions() } : undefined}
          onFocusCapture={windowed ? e => setFocusedRow(Number(e.target.closest<HTMLElement>('[role=option]')?.dataset.index)) : undefined}>
          {windowed && <div aria-hidden style={{ height: rows.getTotalSize() }} />}
          {visibleRows.map(({ index, start }) => {
            const p = filtered[index]
            const isSel = selected?.id === p.id
            const duplicateName = (nameCounts.get(p.name) ?? 0) > 1
            const label = projectLabel(p)
            // Last opened: how long ago, and the date as well once it was not
            // today. When it was created is the row's title.
            const opened = formatFreshness(p.lastOpened, t)
            const openedDay = formatDate(p.lastOpened)
            return <div key={p.id} role="option" aria-selected={isSel} data-testid="project-row" data-selected={isSel || undefined}
              aria-setsize={filtered.length} aria-posinset={index + 1}
              ref={windowed ? rows.measureElement : undefined} data-index={index}
              style={windowed ? { position: 'absolute', left: 0, right: '0.25rem', top: start } : undefined}
              title={t('project.created', { date: formatDate(p.createdAt) })}
              onContextMenu={e => {
                if (switching || renamingId || listFailed || opening) return
                const trigger = e.currentTarget.querySelector<HTMLButtonElement>('[data-project-actions]')
                if (trigger) { e.preventDefault(); showActions(p, trigger) }
              }}
              onClick={() => { if (!renamingId) { setSelectedId(p.id); void handleOpen(p.id) } }}
              className={`${ROW_GRID} group cursor-pointer transition-colors ${isSel ? 'bg-redlog-elevated border-redlog-border' : 'border-transparent hover:bg-redlog-elevated/60 hover:border-redlog-border-subtle'}`}>
            {renamingId === p.id ? <input ref={renameInput} maxLength={PROJECT_NAME_MAX} autoFocus readOnly={renamingPending} aria-label={t('project.rename')} value={renameValue} onChange={e => setRenameValue(e.target.value)} onClick={e => e.stopPropagation()} onKeyDown={e => {
              if (isComposing(e) || renamingPending) return
              if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) void handleRenameCommit(p.id) }
              if (e.key === 'Escape') { e.preventDefault(); dismissToast(`rename:${p.id}`); finishRename(p.id) }
            }} onBlur={() => void handleRenameCommit(p.id)} className={`min-w-0 bg-redlog-surface border border-redlog-border rounded px-2 py-1 ${FIELD_FOCUS_RING}`} /> :
            <button data-project-row={p.id} data-project-open type="button" disabled={listFailed || !!opening} aria-label={label} tabIndex={isSel ? 0 : -1}
              aria-keyshortcuts={switching ? undefined : 'F2 Shift+F10'} onFocus={() => setSelectedId(p.id)}
              className={`min-w-0 text-left rounded py-0.5 ${FIELD_FOCUS_RING} disabled:opacity-60`}>
              <span title={p.name} className="line-clamp-2 [overflow-wrap:anywhere] @min-[40rem]:block @min-[40rem]:truncate font-mono text-xs font-medium text-redlog-text">{p.name}</span>
              {duplicateName && <span className="block break-all text-xs text-redlog-text-dim font-mono">{p.id}</span>}
            </button>}
            <div className={ROW_META}>
              {switching?.currentId === p.id && <span data-testid="project-current-state" className="whitespace-nowrap text-xs text-redlog-warn">{switching.currentState}</span>}
              {p.archivedAt !== undefined && <span data-testid="project-archived" className="whitespace-nowrap text-xs text-redlog-text-dim">{t('project.archived')}</span>}
              <ScopeBadge summary={scopeFor(p.id)} t={t} />
              <span className="whitespace-nowrap font-mono text-xs text-redlog-text-faint">
                {opening === p.id ? t('project.opening') : openedDay && openedDay !== today ? `${opened}, ${openedDay}` : opened}
              </span>
              <span className="whitespace-nowrap font-mono text-xs text-redlog-text-dim @min-[40rem]:w-16 @min-[40rem]:text-right">{p.dbSize != null ? formatSize(p.dbSize) : '—'}</span>
            </div>
            {!switching && <IconButton label={t('project.actions', { name: label })} data-project-actions
              aria-haspopup="menu" aria-expanded={actions?.project.id === p.id} tabIndex={isSel ? 0 : -1}
              disabled={listFailed || !!renamingId || !!opening}
              onClick={e => {
                e.stopPropagation()
                if (actions?.project.id === p.id) closeActions()
                else showActions(p, e.currentTarget)
              }}
              className={`${ROW_ACTIONS} h-7 w-7 pointer-coarse:min-h-[calc(44px/var(--app-zoom,0.9))] pointer-coarse:min-w-[calc(44px/var(--app-zoom,0.9))] text-redlog-text-dim hover:bg-redlog-elevated-hover hover:text-redlog-text`}>
              <DotsThree size={17} aria-hidden />
            </IconButton>}
          </div>
          })}
        </div>
        {actions && <ProjectActions trigger={actions.trigger} onClose={closeActions}
          onRename={() => startRename(actions.project)}
          archived={actions.project.archivedAt !== undefined} onArchive={() => void handleArchive(actions.project)}
          onBackup={() => void handleBackup(actions.project)} onRecover={() => void handleRecover(actions.project)} onDelete={() => void handleDelete(actions.project.id, actions.trigger)} />}
        {hasRecent && filtered.length === 0 && (
          <div className={`text-center space-y-2 ${renamed ? 'py-1' : 'py-8'}`}>
            <p role="status" title={search.trim()} className="line-clamp-2 [overflow-wrap:anywhere] font-mono text-xs text-redlog-text-faint">{searching ? t('project.noResultsFor', { query: search.trim() }) : t('project.noResults')}</p>
            {searching && <Button level="quiet" type="button" data-testid="project-search-clear" onClick={() => { setSearch(''); searchRef.current?.focus() }}>{t('project.clearSearch')}</Button>}
          </div>
        )}

        {renamed && (
          <div className="mt-2 flex shrink-0 flex-wrap items-center justify-center gap-2 text-xs">
            <span role="status" title={renamed.name} className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]">{t('project.renamed', { name: renamed.name })}</span>
            <Button ref={showRenamed} size="compact" level="quiet" onClick={() => {
              focusAfterMove.current = true
              setSearch('')
              setSelectedId(renamed.id)
              setRenamed(null)
            }}>{t('project.showRenamed')}</Button>
          </div>
        )}
        {listStatus === 'loading' && (
          <div data-testid="project-list-status" data-state="loading" className="flex min-h-0 flex-col">
            <StagedLoading label={t('project.listLoading')} skeleton={(
              <div className="space-y-1 py-1 pr-1">
                {[0, 1, 2].map((row) => (
                  <div key={row} className={`${ROW_GRID} border-transparent`}>
                    <div className="h-3 w-3/5 rounded bg-redlog-elevated" />
                    <div className={ROW_META}>
                      <div className="h-[22px] w-28 rounded bg-redlog-elevated" />
                      <div className="h-3 w-32 rounded bg-redlog-elevated" />
                      <div className="h-3 w-16 rounded bg-redlog-elevated" />
                    </div>
                    <div className={`${ROW_ACTIONS} h-7 w-7 rounded bg-redlog-elevated`} />
                  </div>
                ))}
              </div>
            )} />
          </div>
        )}
        {listStatus === 'failed' && (
          <div data-testid="project-list-status" data-state="failed" role="alert" className="rounded-xl border border-redlog-danger/40 bg-redlog-danger/10 p-4 text-center">
            <p className="text-redlog-danger text-xs">{t('project.listFailed')}</p>
            <div className="mt-2 flex flex-wrap justify-center gap-2">
              <Button level="primary" disabled={restoringIndex} onClick={retryList} className="text-xs">
                {t('common.retry')}
              </Button>
              {canRestore && <Button level="quiet" disabled={restoringIndex} onClick={() => void handleRestoreIndex()} className="text-xs">
                {t('project.restoreIndex')}
              </Button>}
            </div>
          </div>
        )}

        {/* C3.2(a) B2e: the imported views, opened or deleted from here; not
            in the switcher, where a project is open. */}
        {!switching && typeof window.redlog?.bundleView?.list === 'function' && (
          <BundleViewsList disabled={bridgeMissing || !!opening || !!dataTask} onOpened={(p) => onProjectOpen({ ...p, bundleView: true })} />
        )}

        {/* Where projects live; left out when that read failed or main is
            older than the call. */}
        {/* Spec 073 FR-039. Rare, so it sits with where projects live rather
            than beside Create in the header. */}
        <div className="mt-3 pt-3 border-t border-redlog-border-subtle flex flex-wrap items-start justify-between gap-x-4 gap-y-2 text-xs text-redlog-text-faint">
          {root ? <div data-testid="project-picker-footer" className="min-w-0 flex-1"><LocalPath path={root} t={t} /></div> : <span />}
          <div className="flex flex-wrap items-center gap-2">
            {/* C3.2(a): someone else's bundle, read-only. Here and not in the
                switcher: nothing is open, so nothing has to be left first. */}
            {!switching && typeof window.redlog?.bundleView?.open === 'function' && (
              <Button level="quiet" size="compact" data-testid="project-import-bundle" disabled={bridgeMissing || !!opening || !!dataTask} onClick={() => setImportOpen(true)}>
                {t('bundleView.importTitle')}
              </Button>
            )}
            <Button level="quiet" size="compact" data-testid="project-restore-backup" disabled={bridgeMissing || listFailed || !!opening || !!dataTask} onClick={() => void handleRestoreBackup()}>
              {t('project.restoreBackup')}
            </Button>
          </div>
        </div>
        <ProjectStorageStatus />
      </div>
      </div>
      </div>
      <CreateProjectModal open={createOpen} root={root} inherit={inheritable} onClose={() => setCreateOpen(false)} onCreated={onProjectOpen} />
      {!switching && <ImportBundleModal open={importOpen} onClose={() => setImportOpen(false)} onOpened={(p) => { setImportOpen(false); onProjectOpen({ ...p, bundleView: true }) }} />}
    </div>
  )
}
