import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useRef, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import '@ui/styles/fonts'
import '@ui/styles/index.css'
import { Button, TITLEBAR_CONTROL } from '@ui/components/Button'
import ProjectPicker, { type PickerPosition } from '@ui/components/ProjectPicker'
import { ToastContainer } from '@ui/components/Toast'
import StatusBar from '@ui/components/StatusBar'
import { DashboardIssues } from '@ui/components/DashboardIssues'
import { raiseIssue } from '@ui/lib/issues'
import { IconButton } from '@ui/components/IconButton'
import { Field } from '@ui/components/settings/SettingsShared'
import { ConfirmDialogContainer, confirmGraded } from '@ui/components/ConfirmDialog'
import { EmptyState } from '@ui/components/EmptyState'
import { LoadingSpinner } from '@ui/components/Feedback'
import GeneralPage from '@ui/components/settings/GeneralPage'
import { DEFAULT_HUD_PREFS } from '../src/core/hud-prefs'
import AboutPage from '@ui/components/settings/AboutPage'
import { I18nProvider, useI18n } from '@ui/i18n'
import { applyDensity, resolveDensity } from '@ui/lib/density'
import { parseUiScale, UI_SCALE_KEY, zoomFor } from '@ui/lib/uiScale'
// visual:compare builds this file against the base commit's src as well, where
// the module may not exist yet; a glob that matches nothing builds there.
const viewNav = import.meta.glob<{ ViewTabs: typeof import('@ui/components/shell/ViewNav').ViewTabs }>(
  '@ui/components/shell/ViewNav.tsx', { eager: true })
const ViewTabs = Object.values(viewNav)[0]?.ViewTabs ?? (() => null)

const params = new URLSearchParams(location.search)
const view = params.get('view') || 'controls'
const Settings = lazy(() => import('@ui/components/Settings'))
if (view === 'settings') {
  // The sheet opens on section 5 here (this machine: appearance, HUD, about),
  // the one that needs no project. Any other call answers "nothing yet"
  // (`on…` subscribes to nothing), so a group's read cannot break the page.
  const known: Record<string, unknown> = {
    platform: 'darwin', config: { get: async () => ({ engagement: { id: 'preview' } }) },
    // The HUD is a section of the appearance page (#138 S2).
    hudPrefs: { get: async () => DEFAULT_HUD_PREFS, set: async (p: object) => ({ ...DEFAULT_HUD_PREFS, ...p }), onChanged: () => () => {} }
  }
  const nothing = (): unknown => new Proxy({}, { get: (_t, prop: string) => (prop.startsWith('on') ? () => () => {} : async () => null) })
  Object.assign(window, { redlog: new Proxy(known, { get: (t, prop: string) => (prop in t ? t[prop] : nothing()) }) })
}
if (view === 'picker') {
  const names = params.has('many') ? Array.from({ length: 200 }, (_, i) => `春季排版 ${i + 1}`)
    : ['春季排版', 'Summer', '秋季排版']
  const rows = names.map((name, i) => ({ id: String(i), name, createdAt: Date.now(), lastOpened: Date.now() }))
  let fail = params.has('fail')
  Object.assign(window, { redlog: { project: {
    list: async () => {
      if (fail) { fail = false; throw new Error('Preview unavailable') }
      if (params.has('loading')) return new Promise(() => {})
      return params.has('empty') ? [] : [...rows]
    },
    // `&slowscope` answers the scope badges late, as a busy main process can.
    scopeSummaries: async () => {
      if (params.has('slowscope')) await new Promise(resolve => setTimeout(resolve, 300))
      return Object.fromEntries(rows.map(p => [p.id,
        p.id === '0' ? { state: 'set', count: 3 } : p.id === '1' ? { state: 'unknown' } : { state: 'unset' }
      ]))
    },
    rename: async (id: string, name: string) => {
      const index = rows.findIndex(p => p.id === id)
      rows[index] = { ...rows[index], name }
      return { ok: true, name }
    },
    open: async (id: string) => {
      const selected = rows.find(p => p.id === id)
      if (selected && params.has('recent')) rows.unshift(...rows.splice(rows.indexOf(selected), 1))
      return selected
    }
  } } })
}
if (view === 'tabs' || view === 'issues') {
  const zero = async () => 0
  const subscribe = () => () => {}
  Object.assign(window, { redlog: {
    events: { getCount: zero, onNewBatch: subscribe },
    chain: { length: zero, anchors: async () => [] }, loot: { getCount: zero, countIsPartial: async () => false },
    scope: { getObservationCount: zero, isConfigured: async () => view === 'issues' },
    project: { active: async () => null },
    capture: { health: async () => ({ verdict: 'healthy', sources: [] }) },
    ip: { getStatus: async () => null, onStatus: subscribe },
    recording: { get: async () => false, onChange: subscribe },
    overlay: { isVisible: async () => false, onVisibilityChanged: subscribe }
  } })
}
if (view === 'issues' && !params.has('empty')) {
  const zh = params.get('lang') === 'zh-TW'
  raiseIssue({ id: 'save', tier: 'attention', title: zh ? '儲存失敗' : 'Save failed' })
  raiseIssue({ id: 'sync', tier: 'pending', title: zh ? '等待同步' : 'Awaiting sync' })
  if (params.has('extra')) raiseIssue({ id: 'update', tier: 'pending', title: zh ? '有可用更新' : 'Update available' })
}
// Synthetic local data only. No clipboard access, updates or external links.
if (view === 'about') {
  let reads = 0
  let copies = 0
  Object.assign(window, { redlog: {
    platform: 'darwin',
    app: {
      cliPath: async () => null,
      onUpdateStatus: () => () => {},
      updateStatus: async () => {
        if (params.has('slow') && !reads++) {
          await new Promise(resolve => setTimeout(resolve, 3000))
          throw Error('offline')
        }
        return { stage: 'idle', method: 'in-app', packaged: true, checkedAt: null }
      },
      checkForUpdates: async () => false
    },
    debug: {
      status: async () => ({ enabled: false, path: '/example/' + '資料夾'.repeat(120) }),
      set: async () => { throw Error('read only') },
      reveal: async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
        throw Error('unavailable')
      }
    },
    clipboard: { writeText: async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
      return ++copies > 1
    } }
  } })
}
if (params.has('lang')) localStorage.setItem('redlog-locale', params.get('lang')!)
if (params.has('scale')) localStorage.setItem(UI_SCALE_KEY, params.get('scale')!)
const scale = parseUiScale(localStorage.getItem(UI_SCALE_KEY))
document.body.style.setProperty('--app-zoom', String(zoomFor(scale)))
applyDensity(resolveDensity(scale, params.get('density')))

function Preview() {
  const { locale, t } = useI18n()
  const zh = locale === 'zh-TW'
  const [value, setValue] = useState('Noto Sans TC')
  const [pressed, setPressed] = useState(true)
  const [empty, setEmpty] = useState(view === 'empty')
  const [opened, setOpened] = useState('')
  const position = useRef<PickerPosition | null>(null)
  if (view === 'settings') return <main className="h-full"><Suspense><Settings request={{ page: 'general' }} /></Suspense></main>
  if (view === 'picker') return <main className="h-full">
    {opened ? <><output>{opened}</output><button onClick={() => setOpened('')}>Back</button></>
      : <ProjectPicker position={position} onProjectOpen={p => setOpened(p.name)} />}
    <ToastContainer />
  </main>
  if (view === 'tabs') return <main className="flex h-11 items-stretch px-pad">
    <ViewTabs view="search" projectId="preview" onNavigate={() => {}} />
  </main>
  if (view === 'issues') return <main className="flex h-full flex-col">
    <div className="flex-1 min-h-0 overflow-auto p-pad"><DashboardIssues onNavigate={() => {}} /></div>
    <StatusBar onDashboard />
  </main>
  if (view === 'frame') return <main className="flex h-full flex-col">
    <header className="h-10 flex items-center px-4">
      <button type="button" className={TITLEBAR_CONTROL}>Close</button>
    </header>
    <details className="flex-1 p-pad"><summary>Details</summary></details>
    <footer className="rl-status-bar h-7 border-t border-redlog-border px-3 flex items-center overflow-hidden">
      <button type="button" className="min-h-6 min-w-6 px-1.5 py-0.5 text-xs rounded">Status</button>
    </footer>
  </main>
  const label = zh ? '字型' : 'Typeface'
  const remove = async () => {
    if (await confirmGraded({
      level: 'irreversible',
      title: zh ? '移除字型' : 'Remove typeface',
      message: value,
      confirmLabel: zh ? '移除' : 'Remove'
    })) setEmpty(true)
  }
  return <main className="mx-auto max-w-xl p-pad space-y-section">
    {view === 'general' ? <><GeneralPage /><ToastContainer /></> : view === 'about' ? <AboutPage t={t} /> : view === 'loading' ? <LoadingSpinner label={t('common.loading')} /> :
      empty ? <EmptyState icon={FolderOpen} title={zh ? '可用字型' : 'Available typefaces'}
        reason={zh ? '這個資料夾沒有字型。' : 'This folder contains no typefaces.'}
        action={{ label: zh ? '選擇其他資料夾' : 'Choose another folder', onClick: () => setEmpty(false) }}
        secondary={{ label: zh ? '使用系統預設字型' : 'Use system default', onClick: () => setEmpty(false) }} /> :
      <>
        <header className="flex items-center justify-between gap-3">
          <h1 className="text-lg font-semibold">{zh ? '顯示偏好' : 'Display preferences'}</h1>
          <IconButton label={zh ? '關閉' : 'Close'} onClick={() => setEmpty(true)}><X size={16} strokeWidth={1.5} /></IconButton>
        </header>
        <Field label={label} value={value} onChange={setValue} readOnly={view === 'readonly'}
          error={value ? undefined : zh ? '請輸入字型名稱。' : 'Enter a typeface.'} />
        <div className="flex flex-wrap gap-gap items-center">
          <Button level="quiet" aria-pressed={pressed} onClick={() => setPressed(!pressed)}>{zh ? '等寬數字' : 'Tabular figures'}</Button>
          <span className={pressed ? 'tabular-nums' : ''}>10,248</span>
        </div>
        <div className="flex flex-wrap gap-gap items-center">
          <Button onClick={remove}>{zh ? '移除' : 'Remove'}</Button>
          <Button disabled>{zh ? '復原' : 'Undo'}</Button>
          <Button level="primary" disabled={!value} onClick={() => setEmpty(true)}>{zh ? '套用' : 'Apply'}</Button>
        </div>
      </>}
  </main>
}

createRoot(document.getElementById('root')!).render(<I18nProvider><Preview /><ConfirmDialogContainer /></I18nProvider>)
