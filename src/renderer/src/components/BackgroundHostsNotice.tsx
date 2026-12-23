import { useCallback, useEffect, useRef, useState } from 'react'
import { diffConfig } from '../../../core/config-patch'
import type { BrowserOwnHost } from '../../../core/http-browser-own'
import { useI18n } from '../i18n'
import { Button } from './Button'
import { Modal } from './Modal'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** Add `hosts` to `scope.personalDomains`, keeping what is there. The list is
 *  read just before the write and sent as the patch's base, so a change made
 *  elsewhere in between is refused, not overwritten. */
async function addToPersonalDomains(hosts: string[]): Promise<boolean> {
  try {
    const config = await window.redlog.config.get() as { engagement?: { id?: string }; scope?: { personalDomains?: string[] } } | null
    const current = config?.scope?.personalDomains ?? []
    const next = [...current, ...hosts.filter(host => !current.includes(host))]
    const ops = diffConfig({ scope: { personalDomains: current } }, { scope: { personalDomains: next } })
    if (ops.length === 0) return true
    const projectId = config?.engagement?.id
    const res = await window.redlog.config.patch({ ops, ...(projectId ? { expectProjectId: projectId } : {}) })
    if (res.ok) window.dispatchEvent(new CustomEvent('redlog:config-saved', { detail: { source: 'background-hosts' } }))
    return res.ok
  } catch {
    return false
  }
}

function HostChoice({ host, requests, checked, onToggle, t }: {
  host: string
  requests: number
  checked: boolean
  onToggle: (host: string) => void
  t: Translate
}): JSX.Element {
  return (
    <li>
      <label className="flex min-h-8 items-center gap-2 py-1 text-xs text-redlog-text cursor-pointer">
        <input type="checkbox" aria-label={host} checked={checked} onChange={() => onToggle(host)}
          className="w-4 h-4 shrink-0 accent-redlog-accent" />
        <span className="min-w-0 flex-1 break-all font-mono">{host}</span>
        <span className="shrink-0 tabular-nums text-redlog-text-dim">{t('httpHistory.counts', { flows: requests })}</span>
      </label>
    </li>
  )
}

function BackgroundHostsDialog({ hosts, onClose, onAdded }: {
  hosts: BrowserOwnHost[]
  onClose: () => void
  onAdded: () => void
}): JSX.Element {
  const { t } = useI18n()
  // Nothing is ticked to begin with. The list is every host that only
  // background requests reached so far, and that includes sites a person also
  // opens themselves (a search engine, a sign-in page): adding is their choice,
  // host by host.
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const chosen = hosts.filter(({ host }) => checked.has(host)).map(({ host }) => host)
  const toggle = useCallback((host: string) => setChecked(prev => {
    const next = new Set(prev)
    if (!next.delete(host)) next.add(host)
    return next
  }), [])
  const allChecked = chosen.length === hosts.length
  const toggleAll = (): void => setChecked(allChecked ? new Set() : new Set(hosts.map(({ host }) => host)))
  const add = async (): Promise<void> => {
    setBusy(true)
    setFailed(false)
    const ok = await addToPersonalDomains(chosen)
    setBusy(false)
    if (ok) onAdded()
    else setFailed(true)
  }
  return (
    <Modal open onClose={onClose} label={t('httpHistory.backgroundListTitle')} testId="background-hosts-dialog"
      panelClassName="bg-redlog-surface border border-redlog-border rounded-xl shadow-2xl max-w-md w-full max-h-[80vh] min-h-0 flex flex-col overflow-hidden">
      <h3 className="shrink-0 px-5 pt-4 pb-2 text-sm font-semibold text-redlog-text">{t('httpHistory.backgroundListTitle')}</h3>
      {/* Only the list scrolls. What adding does stays beside the button that
          does it: with two dozen hosts it used to sit below the fold. */}
      {hosts.length > 1 && (
        <label className="shrink-0 flex min-h-8 items-center gap-2 mx-5 py-1 border-b border-redlog-border text-xs text-redlog-text cursor-pointer">
          <input type="checkbox" checked={allChecked} onChange={toggleAll} className="w-4 h-4 shrink-0 accent-redlog-accent" />
          {t('httpHistory.backgroundSelectAll')}
        </label>
      )}
      <ul data-testid="background-hosts-list" className="min-h-0 overflow-y-auto px-5">
        {hosts.map(({ host, requests }) => (
          <HostChoice key={host} host={host} requests={requests} checked={checked.has(host)} onToggle={toggle} t={t} />
        ))}
      </ul>
      <div className="shrink-0 px-5 py-3 border-t border-redlog-border">
        <p className="text-xs text-redlog-text-dim">{t('httpHistory.backgroundAddEffect')}</p>
        {failed && <p role="alert" className="mt-2 text-xs text-redlog-danger">{t('httpHistory.backgroundAddFailed')}</p>}
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <Button level="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button level="primary" disabled={chosen.length === 0 || busy} onClick={() => { void add() }}>
            {t('httpHistory.backgroundAdd')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

/** One quiet header line when requests look like the operator's browser
 *  talking to itself, and the way to mark those hosts non-work. Read when the
 *  page is shown, when the scope policy changes and after an add: not on every
 *  incoming batch. Renders nothing when the read fails or finds none. */
export function BackgroundHostsNotice({ scopePolicyKey, active }: { scopePolicyKey: string; active: boolean }): JSX.Element | null {
  const { t } = useI18n()
  const [read, setRead] = useState<{ hosts: BrowserOwnHost[]; requests: number } | null>(null)
  const [open, setOpen] = useState(false)
  const live = useRef(true)
  const seq = useRef(0)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const load = useCallback(() => {
    const mine = ++seq.current
    // Inside a promise: a window whose preload predates this method rejects instead of throwing in an effect.
    Promise.resolve().then(() => window.redlog.events.queryBackgroundHosts()).then(reply => {
      if (!live.current || mine !== seq.current) return
      setRead(reply.ok && reply.hosts.length > 0 ? { hosts: reply.hosts, requests: reply.requests } : null)
    }).catch(() => { if (live.current && mine === seq.current) setRead(null) })
  }, [])
  useEffect(() => { if (active) load() }, [load, scopePolicyKey, active])
  if (!read) return null
  return (
    <>
      <span data-testid="background-hosts-line" className="text-xs text-redlog-text-dim">
        {t('httpHistory.backgroundLine', { count: read.requests })}
      </span>
      <Button type="button" size="compact" onClick={() => setOpen(true)}>{t('httpHistory.backgroundReview')}</Button>
      {open && <BackgroundHostsDialog hosts={read.hosts} onClose={() => setOpen(false)}
        onAdded={() => { setOpen(false); load() }} />}
    </>
  )
}
