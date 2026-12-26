import { Button, FIELD_FOCUS_RING } from './Button'
import { SectionLabel } from './SectionLabel'
import { lazy, Suspense, useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { useI18n } from '../i18n'
import { registerPendingSave } from '../lib/pendingSaves'
import { dismissToast, toast } from './Toast'
import { SaveStatus, StagedLoading } from './Feedback'
import type { ConfigState, HookInfo } from './settings/SettingsShared'
import { FieldGroup, isWindows } from './settings/SettingsShared'
import WslPanel from './WslPanel'
import GeneralPage from './settings/GeneralPage'
import ProjectSettings from './settings/ProjectSettings'
import HudPage from './settings/HudPage'
import NetworkPage from './settings/NetworkPage'
import BrowserPage from './settings/BrowserPage'
import ScopePage from './settings/ScopePage'
import CaptureControlPage from './settings/CaptureControlPage'
import AgentsPanel from './settings/AgentsPanel'
import { OptionalSourceRow } from './settings/OptionalSourceRow'
import HooksPanel from './settings/HooksPanel'
import { LocalFootprintGroup } from './settings/LocalFootprintGroup'
import { EnvironmentScanList } from './EnvironmentScanList'
import { parseTarget } from '../lib/navigation'
import PluginsPanel, { isHiddenPlugin } from './settings/PluginsPanel'
import LootRulesGroup from './settings/LootRulesGroup'
import MaskWordsGroup from './settings/MaskWordsGroup'
import RetentionPage from './settings/RetentionPage'
import DeliveryRulesGroup from './settings/DeliveryRulesGroup'
import { searchSettings, type SettingsHit } from '../lib/settingsSearch'
import { isComposing } from '../lib/ime'
import { applyConfigPatch, diffConfig, rebaseDraft, valueAtPath, type ConfigPatchOp, type ConfigSaveResult } from '../../../core/config-patch'

const AboutPage = lazy(() => import('./settings/AboutPage'))

// Existing settings routes. A typo must fail typechecking, not open an empty pane.
// Ten pages (#138 S2): the HUD is a section of `general`, and the loot rules
// are a section of `retention`, each beside the settings it is read with.
export type SettingsPage =
  | 'hooks' | 'browser' | 'agents' | 'captureControl'
  | 'scope' | 'network' | 'retention'
  | 'general' | 'plugins' | 'about'

type HomeBadge = 'local' | 'mixed'
interface HomeRow { id: SettingsPage; label: string; badge?: HomeBadge }

/** The settings home: blocks of one-line rows, each the page's own name (the
 *  same string as the page's heading), the page's current value when it is
 *  cheap and certain, and `›`. */
// A badge marks a row that crosses its block's line, and nothing else (B7):
// capture sources and project settings belong to the open project, so saying
// "this project" on each row repeated the block's own heading. The command
// hook installs on the machine for every project; retention mixes both.
const HOME_SECTIONS: Array<{ key: 'capture' | 'project' | 'machine'; rows: HomeRow[] }> = [
  // What has to be connected before anything is recorded, in the order it is
  // connected: the shell, then HTTP, then the AI tools, then the sources that
  // are off unless asked for. The AI tools have their own row: they were the
  // first block of "other capture sources", a name that did not say so.
  { key: 'capture', rows: [
    { id: 'hooks', label: 'settings.pageHooks', badge: 'local' }, { id: 'browser', label: 'settings.pageBrowser' }, { id: 'agents', label: 'settings.pageAgents' }, { id: 'captureControl', label: 'settings.pageCaptureControl' }
  ] },
  // Project settings and adjacent retention and privacy controls.
  { key: 'project', rows: [
    { id: 'scope', label: 'settings.pageScope' }, { id: 'network', label: 'settings.pageNetwork' }, { id: 'retention', label: 'settings.pageRetention', badge: 'mixed' }
  ] },
  // What belongs to this machine whichever project is open, the version last.
  { key: 'machine', rows: [
    { id: 'general', label: 'settings.pageGeneral' }, { id: 'plugins', label: 'settings.pagePlugins' }, { id: 'about', label: 'settings.pageAbout' }
  ] }
]

const CAPTURE_STATES = ['stopped', 'starting', 'running', 'unavailable', 'failed'] as const
type CaptureState = typeof CAPTURE_STATES[number]
interface HomeReads {
  lootRules: Array<{ id: string }> | null
  plugins: number | null
  /** The shell hooks that are installed, by id and name; [] is "none". */
  shells: Array<{ id: string; name: string }> | null
  capture: { state: CaptureState; listener: string | null } | null
}

/** What the home shows that needs a read from main. `null` is "not known":
 *  still loading, or the read failed — never drawn as 0 or as "stopped". Read
 *  again each time the home list is shown, so a plugin installed or a hook
 *  connected a moment ago is counted. */
function useHomeCounts(onHome: boolean): HomeReads {
  const [lootRules, setLootRules] = useState<Array<{ id: string }> | null>(null)
  const [plugins, setPlugins] = useState<number | null>(null)
  const [shells, setShells] = useState<HomeReads['shells']>(null)
  const [capture, setCapture] = useState<HomeReads['capture']>(null)
  useEffect(() => {
    if (!onHome) return
    let live = true
    // Started inside a promise, so a bridge without the call (a window whose
    // preload predates it) is a failed read like any other, not a crash.
    Promise.resolve().then(() => window.redlog.loot.rules())
      .then((r) => { if (live) setLootRules(Array.isArray(r) ? r : null) }, () => { if (live) setLootRules(null) })
    Promise.resolve().then(() => window.redlog.plugins.list() as Promise<unknown>)
      .then((r) => { if (live) setPlugins(Array.isArray(r) ? r.filter((p) => !isHiddenPlugin(p as { id: string; status: string })).length : null) },
        () => { if (live) setPlugins(null) })
    // The same two reads the pages behind these rows make, so the row cannot
    // say something its page does not.
    Promise.resolve().then(() => window.redlog.hooks.detect() as Promise<unknown>)
      .then((r) => {
        if (!live) return
        setShells(Array.isArray(r)
          ? (r as HookInfo[]).filter((h) => h.builtin && h.id !== 'mitmproxy' && h.installed).map((h) => ({ id: h.id, name: h.name }))
          : null)
      }, () => { if (live) setShells(null) })
    Promise.resolve().then(() => window.redlog.httpCapture.status() as Promise<{ state?: unknown; url?: unknown } | null>)
      .then((r) => {
        if (!live) return
        const state = CAPTURE_STATES.find((known) => known === r?.state)
        let listener: string | null = null
        if (typeof r?.url === 'string') { try { listener = new URL(r.url).host } catch { listener = r.url } }
        setCapture(state ? { state, listener } : null)
      }, () => { if (live) setCapture(null) })
    return () => { live = false }
  }, [onHome])
  return { lootRules, plugins, shells, capture }
}

const SETTINGS_ROW = `w-full text-left px-pad py-[calc(var(--gap)*0.75)] min-h-[max(var(--row-h),calc(32px/var(--app-zoom,0.9)))] pointer-coarse:min-h-[calc(44px/var(--app-zoom,0.9))] hover:bg-redlog-elevated first:rounded-t-lg last:rounded-b-lg ${FIELD_FOCUS_RING}`

function SettingsHomeRow({ row, title, value, onOpen, t }: {
  row: HomeRow; title: string; value: HomeValue | null; onOpen: () => void; t: (k: string, v?: Record<string, string | number>) => string
}): JSX.Element {
  return (
    <button
      data-settings-page={row.id}
      data-settings-entry={`${row.id}:${row.label}`}
      onClick={onOpen}
      className={`${SETTINGS_ROW} grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-[var(--gap)] gap-y-1 @min-[32rem]:grid-cols-[minmax(0,1fr)_auto_auto]`}
    >
      <span className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span data-testid={`settings-home-title-${row.id}`} className="text-sm font-medium text-redlog-text">{title}</span>
        {row.badge && <span className="shrink-0 text-xs px-1.5 rounded border border-redlog-border-subtle text-redlog-text-dim">{t(`settings.home.badge.${row.badge}`)}</span>}
      </span>
      {value && <span data-testid={`settings-home-value-${row.id}`} className={`min-w-0 col-start-1 row-start-2 @min-[32rem]:col-start-2 @min-[32rem]:row-start-1 text-xs tabular-nums ${value.attention ? 'text-redlog-warn' : 'text-redlog-text-dim'}`}>{value.text}</span>}
      <span aria-hidden="true" className="col-start-2 row-start-1 @min-[32rem]:col-start-3 text-xs text-redlog-text-dim">›</span>
    </button>
  )
}

function SettingsSkeleton({ home }: { home: boolean }): JSX.Element {
  return (
    <div className="p-pad space-y-4">
      <div className={`rounded bg-redlog-elevated ${home ? 'h-7 w-24' : 'h-8 w-48 max-w-full'}`} />
      {home && <div className="h-10 rounded bg-redlog-elevated" />}
      {(home ? HOME_SECTIONS.map((section) => section.rows.length) : [3]).map((rows, index) => (
        <div key={index} className="space-y-1">
          <div className="h-4 w-24 rounded bg-redlog-elevated" />
          <div className="divide-y divide-redlog-border-subtle rounded-lg border border-redlog-border bg-redlog-surface">
            {Array.from({ length: rows }, (_, i) => <div key={i} className="h-10" />)}
          </div>
        </div>
      ))}
    </div>
  )
}

/** `attention` marks a state the operator came here to fix: a source that is
 *  not connected or not working. It is the row to open, so it is not dim. */
interface HomeValue { text: string; attention?: boolean }

/** A home row's current value, or null when there is none cheap and certain
 *  to show. Config values come from the read this page already made; values
 *  that needed their own read show nothing until that read has succeeded. */
function homeValue(id: SettingsPage, config: ConfigState, reads: HomeReads, platform: string | undefined,
  t: (k: string, v?: Record<string, string | number>) => string): HomeValue | null {
  switch (id) {
    case 'hooks': {
      if (!reads.shells) return null
      if (reads.shells.length === 0) return { text: t('settings.home.value.hooksNone'), attention: true }
      // Named as the page names them: bash on Windows is Git Bash there.
      const names = reads.shells.map((h) => (h.id === 'shell-bash' && platform === 'win32' ? t('settings.hookName.gitBash') : h.name))
      return { text: t('settings.home.value.hooks', { names: names.join(t('settings.home.value.listSeparator')) }) }
    }
    case 'browser': {
      if (!reads.capture) return null
      const { state, listener } = reads.capture
      const said = t(`httpCapture.state.${state}`)
      return { text: state === 'running' && listener ? `${said} · ${listener}` : said, attention: state === 'failed' || state === 'unavailable' }
    }
    case 'agents': {
      // What this project has switched on, from its own file. Whether a tool's
      // integration is installed is on the page; a row cannot be wrong about
      // a switch it reads from the config in hand.
      const on = Object.values(config.agentTailer?.sources ?? {}).filter((source) => source?.enabled === true).length
      return { text: t(on > 0 ? 'settings.home.value.agentsOn' : 'settings.home.value.agentsOff', { n: on }) }
    }
    case 'scope': return { text: t('settings.home.scope.status', { n: config.scope?.targets?.length ?? 0, m: config.scope?.excludeTargets?.length ?? 0 }) }
    case 'network': {
      const lists = t('settings.home.value.ipLists', { n: config.network?.whitelist?.length ?? 0, m: config.network?.blacklist?.length ?? 0 })
      return { text: config.network?.offline === true ? `${lists} · ${t('settings.offline')}` : lists }
    }
    case 'plugins': return reads.plugins === null ? null : { text: t('settings.home.value.plugins', { n: reads.plugins }) }
    case 'retention': {
      // The page's two counts, each only when it is known: the loot rules that
      // are on need a read, the days kept are in the config in hand.
      const off = new Set(config.loot?.disabledRules ?? [])
      const rules = reads.lootRules && t('settings.home.value.lootRules', { n: reads.lootRules.filter((r) => !off.has(r.id)).length })
      const days = config.retention?.loggedTier?.keepDays
      const kept = typeof days === 'number' && days > 0 && t('settings.home.value.days', { n: days })
      const said = [rules, kept].filter((part): part is string => !!part)
      return said.length ? { text: said.join(' · ') } : null
    }
    case 'about': return { text: `v${__APP_VERSION__}` }
    default: return null
  }
}

interface SaveConflict { config: ConfigState; paths: ConfigPatchOp['path'][] }
interface ParkedDraft {
  work: Promise<boolean> | null
  recover: () => { baseline: ConfigState; draft: ConfigState; conflict: SaveConflict | null }
  unregister: () => void
}

// A detached form can still be saving. Keep its flusher and draft with the
// owning project until the write succeeds or that project's form takes over.
const parkedDrafts = new Map<string | undefined, ParkedDraft>()

const stripBase = (op: ConfigPatchOp): ConfigPatchOp => {
  const { base: _base, baseAbsent: _absent, ...rest } = op
  return rest
}
/** An op that sets `path` to what `source` holds there. */
const pinTo = (source: unknown, path: ConfigPatchOp['path']): ConfigPatchOp => {
  const value = valueAtPath(source, path)
  return value === undefined ? { path, unset: true } : { path, value }
}
const cancelTimer = (timer: { current: ReturnType<typeof setTimeout> | null }): void => {
  if (timer.current !== null) clearTimeout(timer.current)
  timer.current = null
}

/** A link to one capture source is written `settings/captureControl?source=<id>`
 *  whichever page the source's row is on, so links saved or built elsewhere
 *  keep working when a row moves. An AI tool's row is on the agents page. */
const AGENT_SOURCE = 'agent-'
function pageOfSource(page: SettingsPage, sourceId?: string | null): SettingsPage {
  return page === 'captureControl' && sourceId?.startsWith(AGENT_SOURCE) ? 'agents' : page
}

/** `request` is the page a link asked for (lib/navigation.ts). A new object
 *  per request, so asking again for the same page switches back to it. */
export default function Settings({ request = null }: { request?: { page: SettingsPage; scopeCandidate?: string; sourceId?: string } | null } = {}): JSX.Element {
  // The form edits the draft. Each patch uses the baseline for conflict
  // checks, while the home summary reads the latest confirmed config.
  const [config, setConfigState] = useState<ConfigState | null>(null)
  const [confirmed, setConfirmed] = useState<ConfigState | null>(null)
  const baseline = useRef<ConfigState | null>(null)
  const draft = useRef<ConfigState | null>(null)
  const adopt = (fresh: ConfigState, nextBaseline: ConfigState, nextDraft: ConfigState): void => {
    baseline.current = nextBaseline
    draft.current = nextDraft
    setConfirmed(fresh)
    setConfigState(nextDraft)
  }
  const unsaved = (): ConfigPatchOp[] => (baseline.current && draft.current ? diffConfig(baseline.current, draft.current) : [])
  const conflictAt = useRef<SaveConflict | null>(null)
  const failed = useRef(false)
  // `null` is the home list. Settings is one column: a list of pages, and a
  // page opened from it with a way back (#590) — no second sidebar. A link that
  // names a page (`request`) lands on that page directly.
  const [tab, setTab] = useState<SettingsPage | null>(request ? pageOfSource(request.page, request.sourceId) : null)
  // Spec 066: a link between an integration's plugin detail and its Capture
  // sources row. View-only; each side clears it once it has landed.
  const [pluginFocus, setPluginFocus] = useState<{ pluginId: string } | null>(null)
  // The plugin whose detail is open, in place of the plugin list. Held here so
  // the one back control above the page can say where it goes: to the list
  // from a detail, to Settings from the list.
  const [pluginDetail, setPluginDetail] = useState<string | null>(null)
  useEffect(() => { if (tab !== 'plugins') setPluginDetail(null) }, [tab])
  // The capture source (health id) the Capture sources page should land on:
  // from a dashboard warning (`request.sourceId`) or from a plugin's detail.
  const [captureFocus, setCaptureFocus] = useState<string | null>(request?.sourceId ?? null)
  const [pageQuery, setPageQuery] = useState('')
  const [findText, setFindText] = useState<SettingsHit | null>(null)
  const pane = useRef<HTMLDivElement | null>(null)
  const pageHeading = useRef<HTMLHeadingElement | null>(null)
  const homeSearch = useRef<HTMLInputElement | null>(null)
  const homeOrigin = useRef<{ entry: string; scrollTop: number; fromSearch: boolean } | null>(null)
  // Keep offsets in this settings visit only. A search hit or a direct
  // link always takes precedence over the last reading position.
  const offsets = useRef(new Map<SettingsPage, number>())
  const returnedHome = useRef(false)
  const openHomePage = (page: SettingsPage, key: string, hit?: SettingsHit): void => {
    homeOrigin.current = { entry: `${page}:${key}`, scrollTop: pane.current?.scrollTop ?? 0, fromSearch: !!hit }
    setFindText(hit ?? null)
    setTab(page)
  }
  useEffect(() => {
    if (!request) return
    homeOrigin.current = null
    if (pane.current) pane.current.scrollTop = 0
    setTab(pageOfSource(request.page, request.sourceId))
    setCaptureFocus(request.sourceId ?? null)
    setFindText(null)
  }, [request])
  useLayoutEffect(() => {
    const root = pane.current
    if (!root) return
    const origin = homeOrigin.current
    if (tab === null) {
      const row = origin && root.querySelector<HTMLElement>(`[data-settings-entry="${origin.entry}"]`)
      const target = row ?? homeSearch.current
      if (origin || returnedHome.current) target?.focus({ preventScroll: true })
      root.scrollTop = row && origin ? origin.scrollTop : 0
      row?.scrollIntoView?.({ block: 'nearest' })
      homeOrigin.current = null
      returnedHome.current = false
    } else {
      const top = origin && !findText ? offsets.current.get(tab) ?? 0 : 0
      root.scrollTop = top
      if (origin) {
        // After restoring a long page, focus a visible control instead
        // of leaving keyboard users on a heading above the viewport.
        const bounds = root.getBoundingClientRect()
        const visible = top > 0 && Array.from(root.querySelectorAll<HTMLElement>('button:enabled,input:enabled,select:enabled,summary,a[href]')).find(el => {
          const box = el.getBoundingClientRect()
          return el.tabIndex >= 0 && box.height > 0 && box.top >= bounds.top && box.bottom <= bounds.bottom
        })
        ;(visible || pageHeading.current)?.focus({ preventScroll: true })
      }
    }
  }, [tab])
  useEffect(() => {
    if (!findText || findText.page !== tab || !pane.current) return
    const root = pane.current
    const locate = (): boolean => {
      const els = Array.from(root.querySelectorAll<HTMLElement>('h2, h3, label, p, span, button, summary, [title]'))
      const el = root.querySelector<HTMLElement>(`[data-settings-key="${findText.key}"]`)
        ?? els.find((e) => e.textContent?.trim() === findText.text || e.title === findText.text)
        ?? els.find((e) => e.textContent?.includes(findText.text))
      if (!el) return false
      // A delayed match may arrive after the operator already moved on.
      if (document.activeElement === pageHeading.current) {
        const disclosure = el.closest('details')
        if (disclosure) disclosure.open = true
        const control = el.closest('label')?.control ?? el.closest<HTMLElement>('a[href], button, summary, [tabindex]')
        const target = control?.matches(':disabled') ? el : control ?? el
        if (target === el && !el.hasAttribute('tabindex') && el.tabIndex < 0) el.tabIndex = -1
        target.focus({ preventScroll: true })
        el.scrollIntoView?.({ block: 'nearest' })
      }
      const highlight = ['ring-1', 'ring-redlog-accent', 'rounded'].filter((name) => !el.classList.contains(name))
      el.classList.add(...highlight)
      setTimeout(() => el.classList.remove(...highlight), 1600)
      setFindText(null)
      return true
    }
    if (locate()) return
    // CA paths arrive after the page's status read, not during its first render.
    const observer = new MutationObserver(() => { if (locate()) observer.disconnect() })
    observer.observe(root, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [findText, tab])
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [hooks, setHooks] = useState<HookInfo[]>([])
  const { t } = useI18n()
  const homeCounts = useHomeCounts(tab === null)

  useEffect(() => {
    loadConfig()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-save on every change so toggles apply live to the HUD / event pipeline
  // without a manual "save & apply" click. Debounced 350ms so text-input typing
  // coalesces into a single write instead of one per keystroke.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const live = useRef(true)
  const inFlight = useRef<Promise<boolean> | null>(null)

  // A failed first read used to leave "Loading…" on screen for good: the
  // rejection was not handled, so nothing ever said the settings could not be
  // read or offered to try again (#223).
  const [loadFailed, setLoadFailed] = useState(false)
  const readGeneration = useRef(0)
  const loadConfig = (): void => {
    setLoadFailed(false)
    const generation = ++readGeneration.current
    const isCurrent = (): boolean => live.current && generation === readGeneration.current
    void (async () => {
      let fresh = await window.redlog.config.get() as ConfigState
      if (!isCurrent()) return
      let kept = parkedDrafts.get(fresh.engagement?.id)
      while (kept?.work) {
        await kept.work
        if (!isCurrent()) return
        fresh = await window.redlog.config.get() as ConfigState
        if (!isCurrent()) return
        kept = parkedDrafts.get(fresh.engagement?.id)
      }
      if (!kept) { adopt(fresh, fresh, fresh); return }
      const previous = kept.recover()
      const r = rebaseDraft(previous.baseline, previous.draft, fresh)
      adopt(fresh, r.baseline, r.draft)
      conflictAt.current = previous.conflict
      failed.current = true
      setSaveState('failed')
      kept.unregister()
      parkedDrafts.delete(fresh.engagement?.id)
      dismissToast(`settings-save:${fresh.engagement?.id}`)
    })().catch(() => { if (isCurrent()) setLoadFailed(true) })
  }

  const writeConfig = useCallback(async (): Promise<boolean> => {
    // One write at a time, each computed against the baseline the one before
    // it left.
    while (inFlight.current) await inFlight.current
    if (conflictAt.current) return false
    const base = baseline.current
    const sent = draft.current
    if (!base || !sent) return true
    const ops = diffConfig(base, sent)
    if (ops.length === 0) {
      if (live.current && savedTimer.current === null) setSaveState('idle')
      return true
    }
    // The project this form was loaded from. `engagement.id` is the project
    // id — main treats it as the durable attribution boundary — so passing it
    // back lets main refuse a write aimed at a project the operator has since
    // switched away from, rather than applying a stale form to a new
    // engagement.
    const projectId = sent.engagement?.id
    const failureKey = `settings-save:${projectId}`
    cancelTimer(saveTimer)
    cancelTimer(savedTimer)
    if (live.current) setSaveState('saving')
    const showFailure = (): boolean => {
      failed.current = unsaved().length > 0
      if (!failed.current) {
        dismissToast(failureKey)
        const fresh = conflictAt.current?.config
        if (live.current && fresh) adopt(fresh, fresh, fresh)
        conflictAt.current = null
        if (live.current) setSaveState('idle')
        return false
      }
      if (live.current && (conflictAt.current || saveTimer.current === null)) setSaveState('failed')
      return true
    }
    const write = (async (): Promise<boolean> => {
      let res: ConfigSaveResult
      try {
        res = await window.redlog.config.patch({ ops, ...(projectId ? { expectProjectId: projectId } : {}) })
      } catch {
        // Nothing is put back: the draft is still the draft until a save of
        // it succeeds.
        if (showFailure() && !live.current) toast(t('toast.saveFailed'), { type: 'error', key: failureKey })
        return false
      }
      if (!res.ok) {
        if (res.reason === 'conflict') {
          const config = res.config as ConfigState
          conflictAt.current = { config, paths: res.conflicts.map((conflict) => conflict.path) }
          cancelTimer(saveTimer)
          if (live.current) setConfirmed(config)
        }
        if (showFailure() && !live.current) toast(t('toast.saveFailed'), { type: 'error', key: failureKey })
        return false
      }
      window.dispatchEvent(new CustomEvent('redlog:config-saved', { detail: { source: 'settings' } }))
      dismissToast(failureKey)
      conflictAt.current = null
      failed.current = false
      // Main's file is the new baseline. Edits made while this write was on
      // its way are carried onto it; the ones that were not part of this
      // write keep their old baseline value, so a change someone else made to
      // them still reads as a conflict next time.
      const fresh = res.config as ConfigState
      const now = draft.current ?? sent
      const later = diffConfig(sent, now)
      const written = new Set(ops.map((op) => JSON.stringify(op.path)))
      const nextDraft = applyConfigPatch(fresh, later.map(stripBase)).config
      const nextBaseline = applyConfigPatch(fresh, later.filter((op) => !written.has(JSON.stringify(op.path))).map((op) => pinTo(base, op.path))).config
      if (live.current) {
        adopt(fresh, nextBaseline, nextDraft)
        if (unsaved().length === 0) {
          setSaveState('saved')
          savedTimer.current = setTimeout(() => {
            savedTimer.current = null
            setSaveState((state) => state === 'saved' ? 'idle' : state)
          }, 1500)
        }
      } else {
        baseline.current = nextBaseline
        draft.current = nextDraft
      }
      return true
    })().finally(() => { if (inFlight.current === write) inFlight.current = null })
    inFlight.current = write
    return write
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Schedule only edits. Updating the form from a save response must not
  // schedule an extra attempt that could silently retry a later failure.
  const scheduleSave = (): void => {
    cancelTimer(saveTimer)
    cancelTimer(savedTimer)
    if (!inFlight.current && unsaved().length === 0) {
      setSaveState('idle')
      dismissToast(`settings-save:${draft.current?.engagement?.id}`)
      if (conflictAt.current) {
        const fresh = confirmed ?? conflictAt.current.config
        adopt(fresh, fresh, fresh)
      }
      conflictAt.current = null
      failed.current = false
      return
    }
    if (conflictAt.current) return
    setSaveState('saving')
    saveTimer.current = setTimeout(() => { saveTimer.current = null; void writeConfig() }, 350)
  }
  const setConfig = (next: ConfigState): void => {
    draft.current = next
    setConfigState(next)
    scheduleSave()
  }

  const resolveConflict = (keepDraft: boolean): void => {
    const conflict = conflictAt.current
    if (!conflict || !baseline.current || !draft.current) return
    const fresh = confirmed ?? conflict.config
    // A choice covers the fields in this conflict. Changes to other fields
    // still use their original baseline and can raise a separate conflict.
    const pins = conflict.paths.map((path) => pinTo(keepDraft ? conflict.config : fresh, path))
    const base = applyConfigPatch(baseline.current, pins).config
    const next = keepDraft ? draft.current : applyConfigPatch(draft.current, pins).config
    const rebased = rebaseDraft(base, next, fresh)
    adopt(fresh, rebased.baseline, rebased.draft)
    conflictAt.current = null
    if (unsaved().length > 0) void writeConfig()
    else scheduleSave()
  }

  // Another page or view saved (Targets ▸ Add to scope, the capture card).
  // Take what it wrote, and keep this page's own unsaved edits on top.
  useEffect(() => {
    let latest = 0
    const onOutsideSave = (e: Event): void => {
      if ((e as CustomEvent<{ source?: string } | undefined>).detail?.source === 'settings') return
      const request = ++latest
      const base = baseline.current
      if (!base) return
      window.redlog.config.get().then((raw) => {
        if (!live.current || request !== latest || baseline.current !== base || !draft.current) return
        const fresh = raw as ConfigState
        // A late notification can read the next project while the current
        // form is still mounted. Never transfer this draft to its identity.
        if (fresh.engagement?.id !== base.engagement?.id) return
        const r = rebaseDraft(base, draft.current, fresh)
        adopt(fresh, r.baseline, r.draft)
      }).catch(() => {})
    }
    window.addEventListener('redlog:config-saved', onOutsideSave)
    return () => window.removeEventListener('redlog:config-saved', onOutsideSave)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const flushDraft = async (): Promise<boolean> => {
    cancelTimer(saveTimer)
    while (inFlight.current || unsaved().length > 0) {
      if (!(await writeConfig())) return unsaved().length === 0
    }
    return true
  }

  // Keep the detached flusher registered for a project close immediately
  // after leaving Settings. An in-flight write can make a reverted draft
  // dirty again when it lands, so wait for it even when the current diff is empty.
  useEffect(() => {
    live.current = true
    const unregister = registerPendingSave(flushDraft)
    return () => {
      live.current = false
      unregister()
      cancelTimer(saveTimer)
      cancelTimer(savedTimer)
      const b = baseline.current
      const d = draft.current
      if (!b || !d || (!inFlight.current && unsaved().length === 0)) return
      const projectId = d.engagement?.id
      const flush = (): Promise<boolean> => {
        if (kept.work) return kept.work
        kept.work = flushDraft().then((ok) => {
          if (ok) {
            if (parkedDrafts.get(projectId) === kept) parkedDrafts.delete(projectId)
            kept.unregister()
          }
          return ok
        }).finally(() => { kept.work = null })
        return kept.work
      }
      const kept: ParkedDraft = {
        work: null,
        recover: () => ({ baseline: baseline.current ?? b, draft: draft.current ?? d, conflict: conflictAt.current }),
        unregister: registerPendingSave(flush, projectId)
      }
      parkedDrafts.set(projectId, kept)
      if (inFlight.current || !failed.current) void flush()
      else toast(t('toast.saveFailed'), { type: 'error', key: `settings-save:${projectId}` })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!config || !confirmed) {
    return loadFailed ? (
      <div data-testid="settings-load-failed" role="status" className="p-4 text-xs space-y-2">
        <p className="font-semibold text-redlog-text">{t('settings.loadFailedTitle')}</p>
        <p className="text-redlog-text-dim">{t('settings.loadFailedWhy')}</p>
        <Button size="compact" level="quiet"
          onClick={loadConfig}
        >{t('common.retry')}</Button>
      </div>
    ) : <StagedLoading label={t('settings.loading')} skeleton={<SettingsSkeleton home={tab === null} />} />
  }

  const q = pageQuery.trim().toLowerCase()
  const pageLabel = new Map(HOME_SECTIONS.flatMap(section => section.rows.map(row => [row.id, t(row.label)] as const)))
  const hits = tab === null ? searchSettings(pageQuery, t, undefined, window.redlog.platform) : []
  // Page-name matches and field matches share one result list.
  const matchedPages = HOME_SECTIONS.flatMap(section => section.rows)
    .filter(row => tab === null && q && pageLabel.get(row.id)?.toLowerCase().includes(q))
  for (const row of matchedPages) {
    if (!hits.some(hit => hit.page === row.id)) hits.push({ page: row.id, key: row.label, text: pageLabel.get(row.id)! })
  }

  const onSearchKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (isComposing(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return }
    if (e.key === 'Escape' && pageQuery) {
      e.preventDefault()
      e.stopPropagation()
      setPageQuery('')
      homeSearch.current?.focus()
      return
    }
    if (!hits.length || !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-settings-entry]'))
    if (e.key === 'Enter') {
      if (e.target === homeSearch.current) { e.preventDefault(); rows[0]?.click() }
      return
    }
    const at = rows.indexOf(e.target as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? at + 1 : at < 0 ? rows.length - 1 : at - 1
    e.preventDefault()
    const destination = rows[next] ?? homeSearch.current
    destination?.focus()
  }

  const back = (): void => {
    if (tab === 'plugins' && pluginDetail !== null) { setPluginDetail(null); return }
    if (tab && pane.current && homeOrigin.current && !homeOrigin.current.fromSearch) {
      offsets.current.set(tab, pane.current.scrollTop)
    }
    returnedHome.current = true
    setFindText(null)
    setTab(null)
  }

  const onDetailKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || isComposing(e) || e.ctrlKey || e.shiftKey) return
    const keyboardBack = window.redlog.platform === 'darwin'
      ? e.metaKey && e.key === '[' : e.altKey && e.key === 'ArrowLeft'
    const escape = e.key === 'Escape' && !e.altKey && !e.metaKey
    if (!(escape || (keyboardBack && homeOrigin.current))) return
    e.preventDefault()
    e.stopPropagation()
    const details = (e.target as HTMLElement).closest('details[open]')
    if (escape && details instanceof HTMLDetailsElement) {
      details.open = false
      details.querySelector('summary')?.focus()
      return
    }
    back()
  }

  return (
    <div className="flex flex-col h-full">
      <div ref={pane} data-testid="settings-content" data-page={tab ?? 'home'}
        onKeyDown={tab === 'general' || tab === 'about' ? onDetailKey : undefined}
        className="flex-1 min-w-0 min-h-0 overflow-y-auto p-pad space-y-4 [overflow-wrap:anywhere]">
        {tab === null ? (
          <div className="@container space-y-4" data-testid="settings-home" onKeyDown={onSearchKey}>
            <h1 className="text-lg font-semibold text-redlog-text">{t('sidebar.settings')}</h1>
            <input
              ref={homeSearch}
              value={pageQuery}
              onChange={(e) => setPageQuery(e.target.value)}
              placeholder={t('settings.searchSettings')}
              aria-label={t('settings.searchSettings')}
              className={`w-full px-3 py-2 bg-redlog-elevated border border-redlog-border rounded text-sm text-redlog-text placeholder-redlog-muted focus:border-redlog-accent/60 ${FIELD_FOCUS_RING}`}
            />
            {q !== '' && hits.length === 0 && (
              <p role="status" title={pageQuery} className="line-clamp-2 my-4 text-xs text-redlog-text-faint text-center">
                {t('settings.noSettingMatches', { query: pageQuery })}
              </p>
            )}
            {!q && <nav aria-label={t('settings.categories')} className="space-y-section">
              {HOME_SECTIONS.map((sec) => {
                const rows = sec.rows
                if (rows.length === 0) return null
                return (
                  <section key={sec.key} aria-label={t(`settings.home.group.${sec.key}`)}>
                    <SectionLabel className="pb-1">{t(`settings.home.group.${sec.key}`)}</SectionLabel>
                    <div className="divide-y divide-redlog-border-subtle rounded-lg border border-redlog-border bg-redlog-surface">
                      {rows.map((row) => (
                        <SettingsHomeRow key={row.id} row={row} t={t}
                          title={pageLabel.get(row.id) ?? row.id}
                          value={homeValue(row.id, confirmed, homeCounts, window.redlog.platform, t)}
                          onOpen={() => openHomePage(row.id, row.label)} />
                      ))}
                    </div>
                  </section>
                )
              })}
            </nav>}
            {hits.length > 0 && (
              <section data-testid="settings-search-results">
                <SectionLabel className="pb-1">{t('settings.searchResults')}</SectionLabel>
                <div className="divide-y divide-redlog-border-subtle rounded-lg border border-redlog-border bg-redlog-surface">
                  {hits.map((h) => (
                    <button
                      key={`${h.page}:${h.key}`}
                      data-settings-entry={`${h.page}:${h.key}`}
                      onClick={() => openHomePage(h.page, h.key, h)}
                      className={`${SETTINGS_ROW} text-xs text-redlog-text-dim`}
                    >
                      <span className="block [overflow-wrap:anywhere]">{h.text}</span>
                      <span className="block text-redlog-text-faint">{pageLabel.get(h.page)}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-3 pb-1">
            <Button size="compact" level="quiet" data-testid="settings-back" onClick={back}>
              ← {tab === 'plugins' && pluginDetail !== null ? t('plugins.back') : t('nav.backTo', { view: t('sidebar.settings') })}
            </Button>
            <h2 ref={pageHeading} tabIndex={-1} className="text-base font-semibold text-redlog-text">{pageLabel.get(tab)}</h2>
          </div>
        )}
        {tab === 'general' && <><GeneralPage /><HudPage t={t} /></>}
        {tab === 'browser' && <BrowserPage config={config} setConfig={setConfig} t={t} />}
        {tab === 'network' && <NetworkPage config={config} setConfig={setConfig} t={t} />}
        {tab === 'scope' && <><ScopePage candidate={request?.scopeCandidate} config={config} setConfig={setConfig} t={t} /><ProjectSettings config={config} setConfig={setConfig} /></>}
        {tab === 'hooks' && (
          <>
            {/* C2.1: what this machine has, each row opening the page whose
                flow sets it up; the shell hook's install is on this page. */}
            <FieldGroup title={t('environmentScan.title')}>
              <EnvironmentScanList t={t} onOpen={(target) => { const next = parseTarget(target).settingsPage; if (next) setTab(next) }} />
            </FieldGroup>
            <HooksPanel hooks={hooks} setHooks={setHooks} t={t} />
            <LocalFootprintGroup t={t} />
            {/* Windows only. Still shown elsewhere while the project has it on,
                so a project brought from Windows can turn it off. */}
            {(isWindows || config.optionalCapture?.powershellTranscript === true) && (
              <OptionalSourceRow source="powershellTranscript" title={t('settings.powershellTranscriptGroup')}
                hint={t('settings.powershellTranscriptEnableHint')} config={config} setConfig={setConfig} t={t} />
            )}
            {isWindows && <WslPanel t={t} />}
          </>
        )}
        {/* Optional AI integrations are installed per tool and authorized per
            project, both on the tool's own row (#138 S2). */}
        {tab === 'agents' && <AgentsPanel config={config} setConfig={setConfig} t={t}
          onOpenPlugins={(pluginId) => { setPluginFocus({ pluginId }); setTab('plugins') }}
          focusAgentKind={captureFocus?.startsWith(AGENT_SOURCE) ? captureFocus.slice(AGENT_SOURCE.length) : null}
          onFocusHandled={() => setCaptureFocus(null)} />}
        {tab === 'captureControl' && <CaptureControlPage config={config} setConfig={setConfig} t={t} onOpenPlugins={() => setTab('plugins')} onOpenPage={setTab}
          focusSource={captureFocus} onFocusHandled={() => setCaptureFocus(null)} />}
        {/* What is looked for in the record and what leaves with a delivery,
            then how long the record is kept. */}
        {tab === 'retention' && <><LootRulesGroup config={config} setConfig={setConfig} t={t}><MaskWordsGroup config={config} setConfig={setConfig} t={t} /></LootRulesGroup><DeliveryRulesGroup t={t} /><RetentionPage config={config} setConfig={setConfig} t={t} /></>}
        {tab === 'plugins' && <PluginsPanel t={t} config={config} focus={pluginFocus} onFocusHandled={() => setPluginFocus(null)}
          selectedId={pluginDetail} onSelect={setPluginDetail}
          onOpenCaptureSources={(agentKind) => { setCaptureFocus(`${AGENT_SOURCE}${agentKind}`); setTab('agents') }} />}
        {tab === 'about' && (
          <Suspense fallback={<StagedLoading label={t('settings.loading')} skeleton={<SettingsSkeleton home={false} />} />}>
            <AboutPage t={t} />
          </Suspense>
        )}
      </div>

      {saveState !== 'idle' && <div data-testid="settings-save-bar" className="shrink-0 min-w-0 px-pad py-2 border-t border-redlog-border bg-redlog-surface">
        <div
          data-testid={`settings-save-${saveState}`}
          className="flex flex-wrap items-center gap-x-3 gap-y-1"
        >
          <SaveStatus state={saveState}>
            {t(saveState === 'failed' && conflictAt.current ? 'settings.save.conflict' : `settings.save.${saveState}`)}
          </SaveStatus>
          {saveState === 'failed' && (conflictAt.current ? (
            <>
              <Button size="compact" level="quiet" onClick={() => resolveConflict(true)}>{t('settings.save.applyDraft')}</Button>
              <Button size="compact" level="quiet" onClick={() => resolveConflict(false)}>{t('settings.save.keepSaved')}</Button>
            </>
          ) : <Button size="compact" level="quiet" onClick={() => { void writeConfig() }}>{t('settings.save.retry')}</Button>)}
        </div>
      </div>}
    </div>
  )
}
