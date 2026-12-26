import { Button, FIELD_FOCUS_RING } from './Button'
import { IconButton } from './IconButton'
import { ChevronLeft, X } from 'lucide-react'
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
import { useProjectReadOnly } from '../lib/shellStore'
import { useLayoutBelow } from '../hooks/useNarrowViewport'
import { applyConfigPatch, diffConfig, rebaseDraft, valueAtPath, type ConfigPatchOp, type ConfigSaveResult } from '../../../core/config-patch'

const AboutPage = lazy(() => import('./settings/AboutPage'))

// Existing settings routes. A typo must fail typechecking, not open an empty pane.
// Ten groups (#138 S2): the HUD is part of `general`, and the loot rules are
// part of `retention`, each beside the settings it is read with. A route is
// a group inside one of the sheet's five sections (UI v2 spec §3.3f).
export type SettingsPage =
  | 'hooks' | 'browser' | 'agents' | 'captureControl'
  | 'scope' | 'network' | 'retention'
  | 'general' | 'plugins' | 'about'

type SettingsSection = 'project' | 'network' | 'capture' | 'plugins' | 'machine'

/** The five sections, in their numbered order, and the groups of each
 *  (spec §3.3f, §6). Masking, retention and delivery rules are section 1
 *  (§17 item 5); the machine-wide groups are section 5. */
const SECTIONS: ReadonlyArray<{ key: SettingsSection; groups: readonly SettingsPage[] }> = [
  { key: 'project', groups: ['scope', 'retention'] },
  { key: 'network', groups: ['network'] },
  { key: 'capture', groups: ['hooks', 'browser', 'captureControl'] },
  { key: 'plugins', groups: ['agents', 'plugins'] },
  { key: 'machine', groups: ['general', 'about'] }
]
const GROUP_LABEL: Record<SettingsPage, string> = {
  scope: 'settings.pageScope', retention: 'settings.pageRetention', network: 'settings.pageNetwork',
  hooks: 'settings.pageHooks', browser: 'settings.pageBrowser', captureControl: 'settings.pageCaptureControl',
  agents: 'settings.pageAgents', plugins: 'settings.pagePlugins', general: 'settings.pageGeneral', about: 'settings.pageAbout'
}
/** A group whose settings are not all of its section's kind says so (spec
 *  §6.12, B7): commands belong to this machine, the data rules to the project
 *  and to the machine, and plugins are installed on this machine. */
const GROUP_BADGE: Partial<Record<SettingsPage, 'local' | 'mixed'>> = { hooks: 'local', retention: 'mixed', plugins: 'local' }
const sectionOf = (page: SettingsPage): SettingsSection => SECTIONS.find((s) => s.groups.includes(page))?.key ?? 'project'

const CAPTURE_STATES = ['stopped', 'starting', 'running', 'unavailable', 'failed'] as const
type CaptureState = typeof CAPTURE_STATES[number]
interface HomeReads {
  lootRules: Array<{ id: string }> | null
  plugins: number | null
  /** The shell hooks that are installed, by id and name; [] is "none". */
  shells: Array<{ id: string; name: string }> | null
  capture: { state: CaptureState; listener: string | null } | null
  /** The reads that failed: their value is "unknown", never 0 or "stopped". */
  failed: ReadonlySet<'lootRules' | 'plugins' | 'shells' | 'capture'>
}

/** What the section rail shows that needs a read from main. `null` is "not
 *  known yet"; a read that failed is in `failed` and shows "unknown", never 0
 *  or "stopped". Read once each time the sheet opens, so a plugin installed or
 *  a hook connected a moment ago is counted. */
function useHomeCounts(): HomeReads {
  const [lootRules, setLootRules] = useState<Array<{ id: string }> | null>(null)
  const [plugins, setPlugins] = useState<number | null>(null)
  const [shells, setShells] = useState<HomeReads['shells']>(null)
  const [capture, setCapture] = useState<HomeReads['capture']>(null)
  const [failed, setFailed] = useState<HomeReads['failed']>(new Set())
  useEffect(() => {
    let live = true
    const fail = (key: 'lootRules' | 'plugins' | 'shells' | 'capture') => (): void => {
      if (live) setFailed((was) => new Set([...was, key]))
    }
    // Started inside a promise, so a bridge without the call (a window whose
    // preload predates it) is a failed read like any other, not a crash.
    Promise.resolve().then(() => window.redlog.loot.rules())
      .then((r) => { if (!live) return; if (Array.isArray(r)) setLootRules(r); else fail('lootRules')() }, fail('lootRules'))
    Promise.resolve().then(() => window.redlog.plugins.list() as Promise<unknown>)
      .then((r) => {
        if (!live) return
        if (Array.isArray(r)) setPlugins(r.filter((p) => !isHiddenPlugin(p as { id: string; status: string })).length)
        else fail('plugins')()
      }, fail('plugins'))
    // The same two reads the groups behind these rows make, so the rail
    // cannot say something its group does not.
    Promise.resolve().then(() => window.redlog.hooks.detect() as Promise<unknown>)
      .then((r) => {
        if (!live) return
        if (!Array.isArray(r)) { fail('shells')(); return }
        setShells((r as HookInfo[]).filter((h) => h.builtin && h.id !== 'mitmproxy' && h.installed).map((h) => ({ id: h.id, name: h.name })))
      }, fail('shells'))
    Promise.resolve().then(() => window.redlog.httpCapture.status() as Promise<{ state?: unknown; url?: unknown } | null>)
      .then((r) => {
        if (!live) return
        const state = CAPTURE_STATES.find((known) => known === r?.state)
        let listener: string | null = null
        if (typeof r?.url === 'string') { try { listener = new URL(r.url).host } catch { listener = r.url } }
        if (state) setCapture({ state, listener }); else fail('capture')()
      }, fail('capture'))
    return () => { live = false }
  }, [])
  return { lootRules, plugins, shells, capture, failed }
}

const RAIL_ROW = `w-full text-left px-2 py-1 min-h-[max(var(--row-h),calc(32px/var(--app-zoom,0.9)))] pointer-coarse:min-h-[calc(44px/var(--app-zoom,0.9))] rounded hover:bg-redlog-elevated ${FIELD_FOCUS_RING}`

/** One group in the section rail: its name and, beside it, its current value
 *  when that is cheap and certain (spec §6 item 12, "a summary by the name"). */
function RailGroupLink({ page, title, value, badge, current, onOpen }: {
  page: SettingsPage; title: string; value: HomeValue | null; badge: string | null; current: boolean; onOpen: () => void
}): JSX.Element {
  return (
    <button type="button" data-settings-page={page} aria-current={current ? 'location' : undefined} onClick={onOpen}
      className={`${RAIL_ROW} block ${current ? 'bg-redlog-elevated text-redlog-text' : 'text-redlog-text-dim'}`}>
      <span data-testid={`settings-home-title-${page}`} className="block text-xs">{title}</span>
      {badge && <span data-testid={`settings-home-badge-${page}`} className="block text-xs text-redlog-text-faint">{badge}</span>}
      {/* The line is there while the value loads, so the rail does not move. */}
      <span data-testid={`settings-home-value-${page}`} className={`block min-h-4 text-xs tabular-nums ${value?.attention ? 'text-redlog-warn' : 'text-redlog-text-faint'}`}>{value?.text ?? ''}</span>
    </button>
  )
}

function SettingsSkeleton(): JSX.Element {
  return (
    <div className="p-pad space-y-4">
      <div className="h-8 w-48 max-w-full rounded bg-redlog-elevated" />
      <div className="divide-y divide-redlog-border-subtle rounded-lg border border-redlog-border bg-redlog-surface">
        {Array.from({ length: 3 }, (_, i) => <div key={i} className="h-10" />)}
      </div>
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
      if (reads.failed.has('shells')) return { text: t('settings.home.value.unknown') }
      if (!reads.shells) return null
      if (reads.shells.length === 0) return { text: t('settings.home.value.hooksNone'), attention: true }
      // Named as the page names them: bash on Windows is Git Bash there.
      const names = reads.shells.map((h) => (h.id === 'shell-bash' && platform === 'win32' ? t('settings.hookName.gitBash') : h.name))
      return { text: t('settings.home.value.hooks', { names: names.join(t('settings.home.value.listSeparator')) }) }
    }
    case 'browser': {
      if (reads.failed.has('capture')) return { text: t('settings.home.value.unknown') }
      if (!reads.capture) return null
      const { state, listener } = reads.capture
      const said = t(`httpCapture.state.${state}`)
      return { text: state === 'running' && listener ? `${said}, ${listener}` : said, attention: state === 'failed' || state === 'unavailable' }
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
      return { text: config.network?.offline === true ? `${lists}, ${t('settings.offline')}` : lists }
    }
    case 'plugins':
      if (reads.failed.has('plugins')) return { text: t('settings.home.value.unknown') }
      return reads.plugins === null ? null : { text: t('settings.home.value.plugins', { n: reads.plugins }) }
    case 'retention': {
      // The page's two counts, each only when it is known: the loot rules that
      // are on need a read, the days kept are in the config in hand.
      const off = new Set(config.loot?.disabledRules ?? [])
      const rules = reads.lootRules && t('settings.home.value.lootRules', { n: reads.lootRules.filter((r) => !off.has(r.id)).length })
      const days = config.retention?.loggedTier?.keepDays
      const kept = typeof days === 'number' && days > 0 && t('settings.home.value.days', { n: days })
      const said = [rules, kept].filter((part): part is string => !!part)
      return said.length ? { text: said.join(', ') } : null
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

/** `request` is the group a link asked for (lib/navigation.ts); null opens
 *  section 1. A new object per request, so asking again for the same group
 *  goes back to it. `onClose` closes the sheet (SettingsSheet). */
export default function Settings({ request = null, onClose }: {
  request?: { page: SettingsPage; scopeCandidate?: string; sourceId?: string } | null
  onClose?: () => void
} = {}): JSX.Element {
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
  // The group a link or the rail asked for, and so the section on screen
  // (spec §3.3f). Every group of a section is on screen at once; the group is
  // where it scrolls to.
  const firstGroup = request ? pageOfSource(request.page, request.sourceId) : 'scope'
  const [group, setGroup] = useState<SettingsPage>(firstGroup)
  const section = sectionOf(group)
  // Bumped by every move, so a move to the group already chosen scrolls again.
  const [moved, setMoved] = useState(0)
  // How many times each group has been moved to. A group is drawn afresh when
  // it is moved to, as a page was when it was opened: what it read (the AI
  // tools a moment after one was installed beside it) is read again.
  const [visits, setVisits] = useState<Partial<Record<SettingsPage, number>>>({})
  // Spec 066: a link between an integration's plugin detail and its Capture
  // sources row. View-only; each side clears it once it has landed.
  const [pluginFocus, setPluginFocus] = useState<{ pluginId: string } | null>(null)
  // The plugin whose detail is open, in place of the plugin list. Held here so
  // the Back control above the list can return to it.
  const [pluginDetail, setPluginDetail] = useState<string | null>(null)
  useEffect(() => { if (section !== 'plugins') setPluginDetail(null) }, [section])
  // The capture source (health id) the Capture sources group should land on:
  // from a dashboard warning (`request.sourceId`) or from a plugin's detail.
  const [captureFocus, setCaptureFocus] = useState<string | null>(request?.sourceId ?? null)
  const [pageQuery, setPageQuery] = useState('')
  const [findText, setFindText] = useState<SettingsHit | null>(null)
  const pane = useRef<HTMLDivElement | null>(null)
  const search = useRef<HTMLInputElement | null>(null)
  const readOnly = useProjectReadOnly()
  const narrow = useLayoutBelow(960)
  const goTo = (page: SettingsPage, hit?: SettingsHit): void => {
    setFindText(hit ?? null)
    setGroup(page)
    setMoved((n) => n + 1)
    setVisits((was) => ({ ...was, [page]: (was[page] ?? 0) + 1 }))
  }
  useEffect(() => {
    if (!request) return
    setCaptureFocus(request.sourceId ?? null)
    goTo(pageOfSource(request.page, request.sourceId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request])
  // A move puts the group at the top and its heading in focus, so keyboard
  // and screen-reader users land where the link said. The first render waits
  // for the form, which arrives after the config read.
  const landed = useRef(-1)
  useLayoutEffect(() => {
    const root = pane.current
    if (!root || landed.current === moved) return
    const heading = root.querySelector<HTMLElement>(`[data-settings-group="${group}"] [data-group-heading]`)
    if (!heading) return
    landed.current = moved
    root.scrollTop = 0
    heading.scrollIntoView?.({ block: 'start' })
    // A link to one capture source lands on that source's row instead.
    if (moved > 0 && !captureFocus) heading.focus({ preventScroll: true })
  })
  useEffect(() => {
    if (!findText || sectionOf(findText.page) !== section || !pane.current) return
    const root = pane.current
    const locate = (): boolean => {
      const els = Array.from(root.querySelectorAll<HTMLElement>('h2, h3, label, p, span, button, summary, [title]'))
      const el = root.querySelector<HTMLElement>(`[data-settings-key="${findText.key}"]`)
        ?? els.find((e) => e.textContent?.trim() === findText.text || e.title === findText.text)
        ?? els.find((e) => e.textContent?.includes(findText.text))
      if (!el) return false
      // A delayed match may arrive after the operator already moved on.
      if (document.activeElement?.hasAttribute('data-group-heading')) {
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
  }, [findText, section])
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [hooks, setHooks] = useState<HookInfo[]>([])
  const { t } = useI18n()
  const homeCounts = useHomeCounts()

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
    ) : <StagedLoading label={t('settings.loading')} skeleton={<SettingsSkeleton />} />
  }

  const q = pageQuery.trim().toLowerCase()
  const groupLabel = (page: SettingsPage): string => t(GROUP_LABEL[page])
  const hits = q ? searchSettings(pageQuery, t, undefined, window.redlog.platform) : []
  // Group-name matches and field matches share one result list.
  for (const page of SECTIONS.flatMap((sec) => sec.groups)) {
    if (q && groupLabel(page).toLowerCase().includes(q) && !hits.some((hit) => hit.page === page)) {
      hits.push({ page, key: GROUP_LABEL[page], text: groupLabel(page) })
    }
  }
  const openHit = (hit: SettingsHit): void => { setPageQuery(''); goTo(hit.page, hit) }

  // Enter opens the first result; the arrows move between the results and
  // back to the field. Escape is the sheet's (spec §12.3): it closes the sheet
  // with a query in the field too.
  const onSearchKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (isComposing(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return }
    if (!hits.length || !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
    // The field is in the top bar and the results are in the pane: one list.
    const rows = Array.from((pane.current ?? e.currentTarget).querySelectorAll<HTMLButtonElement>('button[data-settings-entry]'))
    if (e.key === 'Enter') {
      if (e.target === search.current) { e.preventDefault(); rows[0]?.click() }
      return
    }
    const at = rows.indexOf(e.target as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? at + 1 : at < 0 ? rows.length - 1 : at - 1
    e.preventDefault()
    ;(rows[next] ?? search.current)?.focus()
  }

  // An open disclosure folds on Escape while the focus is inside it; the
  // Escape is then answered here, and the sheet stays open. The plugin detail
  // goes back with ⌘[ or Alt+←, as a page does.
  const onContentKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || isComposing(e) || e.ctrlKey || e.shiftKey) return
    if (e.key === 'Escape' && !e.altKey && !e.metaKey) {
      const details = (e.target as HTMLElement).closest('details[open]')
      if (!(details instanceof HTMLDetailsElement)) return
      e.preventDefault()
      e.stopPropagation()
      details.open = false
      details.querySelector('summary')?.focus()
      return
    }
    const keyboardBack = window.redlog.platform === 'darwin' ? e.metaKey && e.key === '[' : e.altKey && e.key === 'ArrowLeft'
    if (keyboardBack && section === 'plugins' && pluginDetail !== null) {
      e.preventDefault()
      setPluginDetail(null)
    }
  }

  const sectionTitle = (key: SettingsSection): string => t(`settings.section.${key}`)
  const groups = SECTIONS.find((sec) => sec.key === section)?.groups ?? []
  // Spec §10.2: in a read-only project sections 1 to 4 stay where they are,
  // disabled; section 5, this machine's, is usable.
  const locked = readOnly && section !== 'machine'

  const groupBody = (page: SettingsPage): JSX.Element | null => {
    switch (page) {
      case 'general': return <><GeneralPage /><HudPage t={t} /></>
      case 'browser': return <BrowserPage config={config} setConfig={setConfig} t={t} />
      case 'network': return <NetworkPage config={config} setConfig={setConfig} t={t} />
      case 'scope': return <><ScopePage candidate={request?.scopeCandidate} config={config} setConfig={setConfig} t={t} /><ProjectSettings config={config} setConfig={setConfig} /></>
      case 'hooks': return (
        <>
          {/* C2.1: what this machine has, each row opening the group whose
              flow sets it up; the shell hook's install is in this group. */}
          <FieldGroup title={t('environmentScan.title')}>
            <EnvironmentScanList t={t} onOpen={(target) => { const next = parseTarget(target).settingsPage; if (next) goTo(next) }} />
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
      )
      // Optional AI integrations are installed per tool and authorized per
      // project, both on the tool's own row (#138 S2).
      case 'agents': return <AgentsPanel config={config} setConfig={setConfig} t={t}
        onOpenPlugins={(pluginId) => { setPluginFocus({ pluginId }); goTo('plugins') }}
        focusAgentKind={captureFocus?.startsWith(AGENT_SOURCE) ? captureFocus.slice(AGENT_SOURCE.length) : null}
        onFocusHandled={() => setCaptureFocus(null)} />
      case 'captureControl': return <CaptureControlPage config={config} setConfig={setConfig} t={t} onOpenPlugins={() => goTo('plugins')} onOpenPage={(next) => goTo(next)}
        focusSource={captureFocus} onFocusHandled={() => setCaptureFocus(null)} />
      // What is looked for in the record and what leaves with a delivery,
      // then how long the record is kept.
      case 'retention': return <><LootRulesGroup config={config} setConfig={setConfig} t={t}><MaskWordsGroup config={config} setConfig={setConfig} t={t} /></LootRulesGroup><DeliveryRulesGroup t={t} /><RetentionPage config={config} setConfig={setConfig} t={t} /></>
      case 'plugins': return (
        <>
          {pluginDetail !== null && (
            <Button size="compact" level="quiet" data-testid="settings-back" onClick={() => setPluginDetail(null)}>
              <ChevronLeft size={14} aria-hidden className="mr-1 inline" />{t('plugins.back')}
            </Button>
          )}
          <PluginsPanel t={t} config={config} focus={pluginFocus} onFocusHandled={() => setPluginFocus(null)}
            selectedId={pluginDetail} onSelect={setPluginDetail}
            onOpenCaptureSources={(agentKind) => { setCaptureFocus(`${AGENT_SOURCE}${agentKind}`); goTo('agents') }} />
        </>
      )
      case 'about': return (
        <Suspense fallback={<StagedLoading label={t('settings.loading')} skeleton={<SettingsSkeleton />} />}>
          <AboutPage t={t} />
        </Suspense>
      )
      default: return null
    }
  }

  return (
    <div className="flex flex-col h-full min-h-0" data-testid="settings-root">
      {/* The sheet's fixed top: its name, the search over every section, and
          the close control. */}
      <div className="shrink-0 flex items-center gap-3 px-pad py-2 border-b border-redlog-border" onKeyDown={onSearchKey}>
        <h1 className="shrink-0 text-base font-semibold text-redlog-text">{t('sidebar.settings')}</h1>
        <input
          ref={search}
          type="search"
          data-testid="settings-search"
          value={pageQuery}
          onChange={(e) => setPageQuery(e.target.value)}
          placeholder={t('settings.searchSettings')}
          aria-label={t('settings.searchSettings')}
          className={`min-w-0 flex-1 px-3 py-1.5 bg-redlog-elevated border border-redlog-border rounded text-sm text-redlog-text placeholder-redlog-muted focus:border-redlog-accent/60 ${FIELD_FOCUS_RING}`}
        />
        {onClose && (
          <IconButton label={t('common.close')} data-testid="settings-close" onClick={onClose}
            className="h-7 w-7 border border-redlog-border text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text">
            <X size={16} strokeWidth={1.5} aria-hidden />
          </IconButton>
        )}
      </div>
      <div className={`flex-1 min-h-0 flex ${narrow ? 'flex-col' : ''}`}>
        {narrow ? (
          // Under 960 px the rail becomes one picker of every group, by section.
          <label className="shrink-0 flex items-center gap-2 px-pad py-2 border-b border-redlog-border-subtle text-xs text-redlog-text-dim">
            <span className="shrink-0">{t('settings.sectionPicker')}</span>
            <select data-testid="settings-section-select" value={group} onChange={(e) => goTo(e.target.value as SettingsPage)}
              className={`min-w-0 flex-1 min-h-[var(--control-h)] bg-redlog-surface border border-redlog-border rounded px-2 text-xs text-redlog-text ${FIELD_FOCUS_RING}`}>
              {SECTIONS.map((sec) => (
                <optgroup key={sec.key} label={sectionTitle(sec.key)}>
                  {sec.groups.map((page) => <option key={page} value={page}>{groupLabel(page)}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
        ) : (
          <nav aria-label={t('settings.categories')} data-testid="settings-rail"
            className="shrink-0 w-60 overflow-y-auto border-r border-redlog-border-subtle p-2 space-y-3">
            {SECTIONS.map((sec) => (
              <section key={sec.key} data-settings-section={sec.key} aria-label={sectionTitle(sec.key)}>
                <SectionLabel className="px-2 pb-1">{sectionTitle(sec.key)}</SectionLabel>
                {sec.groups.map((page) => (
                  <RailGroupLink key={page} page={page} title={groupLabel(page)} current={page === group}
                    badge={GROUP_BADGE[page] ? t(`settings.home.badge.${GROUP_BADGE[page]}`) : null}
                    value={homeValue(page, confirmed, homeCounts, window.redlog.platform, t)}
                    onOpen={() => goTo(page)} />
                ))}
              </section>
            ))}
          </nav>
        )}
        <div ref={pane} data-testid="settings-content" data-page={group} data-section={section}
          role="region" aria-label={q ? t('settings.searchResults') : sectionTitle(section)}
          onKeyDown={onContentKey}
          className="flex-1 min-w-0 min-h-0 overflow-y-auto p-pad space-y-4 [overflow-wrap:anywhere]">
          {q ? (
            <div onKeyDown={onSearchKey}>
              {hits.length === 0 ? (
                <p role="status" title={pageQuery} className="line-clamp-2 my-4 text-xs text-redlog-text-faint text-center">
                  {t('settings.noSettingMatches', { query: pageQuery })}
                </p>
              ) : (
                <section data-testid="settings-search-results">
                  <SectionLabel className="pb-1">{t('settings.searchResults')}</SectionLabel>
                  <div className="divide-y divide-redlog-border-subtle rounded-lg border border-redlog-border bg-redlog-surface">
                    {hits.map((h) => (
                      <button
                        key={`${h.page}:${h.key}`}
                        type="button"
                        data-settings-entry={`${h.page}:${h.key}`}
                        onClick={() => openHit(h)}
                        className={`${RAIL_ROW} rounded-none text-xs text-redlog-text-dim`}
                      >
                        <span className="block [overflow-wrap:anywhere]">{h.text}</span>
                        <span className="block text-redlog-text-faint">{sectionTitle(sectionOf(h.page))}, {groupLabel(h.page)}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <>
              {locked && <p role="note" data-testid="settings-read-only" className="text-xs text-redlog-text-dim">{t('settings.readOnlySection')}</p>}
              {/* A disabled fieldset disables every control inside it and keeps
                  each where it is (spec §10.2). */}
              <fieldset disabled={locked} className="m-0 p-0 border-0 min-w-0 space-y-section">
                {groups.map((page) => (
                  <section key={`${page}:${visits[page] ?? 0}`} data-settings-group={page} aria-labelledby={`settings-group-${page}`} className="space-y-4">
                    <h3 id={`settings-group-${page}`} data-group-heading tabIndex={-1} className="text-sm font-semibold text-redlog-text outline-none">{groupLabel(page)}</h3>
                    {groupBody(page)}
                  </section>
                ))}
              </fieldset>
            </>
          )}
        </div>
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
