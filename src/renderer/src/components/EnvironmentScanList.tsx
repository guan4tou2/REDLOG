import { Button } from './Button'
import { useReadState } from '../lib/readState'
import type { EnvironmentItem, EnvironmentScan } from '../../../core/environment-scan'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** C2.1: what this machine has that RedLog can record, and the existing flow
 *  that sets each one up. Self-contained on purpose: it reads its own scan,
 *  draws a plain list and assumes nothing about the page around it, so UI v2
 *  can move it into the empty Feed (Day-0 cards) without a rewrite.
 *
 *  The scan runs when the list is shown and when the operator asks for a
 *  rescan, never on a timer. A row says "found" or "set up", never
 *  "verified": only a real event says a source records. */
export function EnvironmentScanList({ t, onOpen, load = () => window.redlog.environment.scan() }: {
  t: Translate
  /** Opens a navigation target (lib/navigation.ts), as the caller routes it. */
  onOpen: (target: string) => void
  load?: () => Promise<EnvironmentScan>
}): JSX.Element {
  const read = useReadState(load)
  const scan = read.state.value
  const busy = read.state.phase === 'loading'
  return (
    <div data-testid="environment-scan" aria-busy={busy} className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-redlog-text-dim">{t('environmentScan.intro')}</p>
        <Button size="compact" level="secondary" data-testid="environment-scan-rescan" disabled={busy} onClick={read.retry}>
          {busy ? t('environmentScan.scanning') : t('environmentScan.rescan')}
        </Button>
      </div>
      {read.state.phase === 'failed' && !scan ? (
        <div role="alert" data-testid="environment-scan-failed" className="space-y-1">
          <p className="text-redlog-text">{t('environmentScan.failed')}</p>
          <p className="break-all font-mono text-redlog-text-faint">{read.state.error}</p>
        </div>
      ) : !scan ? (
        <p role="status" data-testid="environment-scan-loading" className="text-redlog-text-dim">{t('environmentScan.scanning')}</p>
      ) : (
        <ul data-testid="environment-scan-items" className="divide-y divide-redlog-border-subtle rounded border border-redlog-border-subtle">
          {scan.items.map((item) => <EnvironmentRow key={item.id} item={item} t={t} onOpen={onOpen} />)}
        </ul>
      )}
    </div>
  )
}

/** The AI tools keep the names the capture card already gives them. */
const ITEM_LABEL: Record<EnvironmentItem['id'], string> = {
  shell: 'environmentScan.item.shell',
  tmux: 'environmentScan.item.tmux',
  'proxy-8080': 'environmentScan.item.proxy-8080',
  'claude-code': 'capture.agentClaudeCode',
  codex: 'capture.agentCodex'
}

function stateText(item: EnvironmentItem, t: Translate): string {
  switch (item.state) {
    case 'found': return t('environmentScan.state.found')
    case 'set-up': return t('environmentScan.state.setUp')
    case 'absent': return t('environmentScan.state.absent')
    default: return t('environmentScan.state.unknown')
  }
}

function detailText(item: EnvironmentItem, t: Translate): string | null {
  if (item.state === 'unknown') return item.error ?? null
  switch (item.id) {
    case 'shell': {
      const shells = item.shells ?? []
      if (shells.length === 0) return item.loginShell ? t('environmentScan.shell.loginOnly', { shell: item.loginShell }) : null
      const on = shells.filter((s) => s.installed).map((s) => s.name)
      const off = shells.filter((s) => !s.installed).map((s) => s.name)
      return [
        on.length > 0 ? t('environmentScan.shell.hooked', { shells: on.join(', ') }) : null,
        off.length > 0 ? t('environmentScan.shell.notHooked', { shells: off.join(', ') }) : null
      ].filter(Boolean).join(' ')
    }
    case 'tmux': return item.state === 'found' ? t('environmentScan.tmux.found') : null
    case 'proxy-8080':
      if (item.state !== 'found') return null
      return item.holder ? t('environmentScan.proxy.foundBy', { holder: item.holder }) : t('environmentScan.proxy.found')
    default:
      return item.root ? t('environmentScan.agent.root', { root: item.root }) : null
  }
}

function actionLabel(item: EnvironmentItem, t: Translate): string | null {
  if (!item.action || item.state === 'absent') return null
  if (item.state === 'found' && item.id !== 'tmux') return t('environmentScan.action.setUp')
  return t('environmentScan.action.open')
}

function EnvironmentRow({ item, t, onOpen }: { item: EnvironmentItem; t: Translate; onOpen: (target: string) => void }): JSX.Element {
  const detail = detailText(item, t)
  const label = actionLabel(item, t)
  const tone = item.state === 'set-up' ? 'text-redlog-text' : item.state === 'unknown' ? 'text-redlog-warn' : 'text-redlog-text-dim'
  return (
    <li data-testid={`environment-item-${item.id}`} data-state={item.state} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-redlog-text">
          {t(ITEM_LABEL[item.id])}
          <span className={`ml-2 ${tone}`}>{stateText(item, t)}</span>
        </p>
        {detail && <p className="break-words text-redlog-text-faint">{detail}</p>}
      </div>
      {label && item.action && (
        <Button size="compact" level="secondary" data-testid={`environment-open-${item.id}`} onClick={() => onOpen(item.action!)}>
          {label}
        </Button>
      )}
    </li>
  )
}
