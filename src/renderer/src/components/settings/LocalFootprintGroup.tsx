import { useState } from 'react'
import { Button } from '../Button'
import { CopyButton } from '../CopyButton'
import { toast } from '../Toast'
import { useReadState, describeError } from '../../lib/readState'
import { FieldGroup } from './SettingsShared'
import { formatDateTime } from '../../lib/time'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** #175: what RedLog changed on this machine outside its own data, in one
 *  list, with one Restore for the part RedLog can undo itself. The list is
 *  read from the files, the way removal reads them, so what it names is what
 *  Restore takes out. The CA needs the operator's privileges, so it is a
 *  command, not a button. */
export function LocalFootprintGroup({ t }: { t: Translate }): JSX.Element {
  const read = useReadState(() => window.redlog.hooks.footprint())
  const [confirming, setConfirming] = useState(false)
  const [restoring, setRestoring] = useState(false)
  // Path B: the system CA install whose removal is being confirmed, by SHA-1.
  const [removingCa, setRemovingCa] = useState<string | null>(null)
  const [caBusy, setCaBusy] = useState(false)
  const fp = read.state.value
  const files = fp ? [...new Set(fp.hooks.flatMap((h) => h.files))] : []

  async function restore(): Promise<void> {
    setRestoring(true)
    try {
      const r = await window.redlog.hooks.restoreFootprint()
      read.update(() => r.footprint)
      toast(t('settings.footprint.restored', { count: r.removed.length }), {
        type: 'success',
        why: t('settings.footprint.restoredWhy')
      })
    } catch (e) {
      toast(t('settings.footprint.restoreFailed'), { type: 'error', detail: describeError(e) })
    } finally {
      setRestoring(false)
      setConfirming(false)
    }
  }

  async function removeCa(sha1: string): Promise<void> {
    setCaBusy(true)
    try {
      const r = await window.redlog.hooks.removeSystemCa(sha1)
      if (r.ok) toast(t('settings.footprint.systemCaRemoved'), 'success')
      else if (r.reason === 'cancelled') toast(t('settings.systemPromptClosed'), 'info')
      else toast(t('settings.footprint.systemCaRemoveFailed'), { type: 'error', detail: r.error ?? r.reason })
      read.retry()
    } catch (e) {
      toast(t('settings.footprint.systemCaRemoveFailed'), { type: 'error', detail: describeError(e) })
    } finally {
      setCaBusy(false)
      setRemovingCa(null)
    }
  }

  return (
    <FieldGroup title={t('settings.footprint.title')}>
      <div data-testid="local-footprint" className="space-y-3 rounded border border-redlog-border bg-redlog-surface/50 p-3 text-xs">
        {read.state.phase === 'failed' && !fp ? (
          <div role="alert" className="space-y-2">
            <p className="text-redlog-text">{t('settings.footprint.readFailed')}</p>
            <p className="break-all font-mono text-redlog-text-faint">{read.state.error}</p>
            <Button level="secondary" onClick={read.retry}>{t('common.retry')}</Button>
          </div>
        ) : !fp ? (
          <p className="text-redlog-text-dim">{t('settings.footprint.reading')}</p>
        ) : (
          <>
            {files.length === 0 ? (
              <p data-testid="local-footprint-clean" className="text-redlog-text-dim">{t('settings.footprint.noHookLines')}</p>
            ) : (
              <div className="space-y-1.5">
                <p className="text-redlog-text">{t('settings.footprint.hookLines')}</p>
                <ul data-testid="local-footprint-files" className="space-y-1">
                  {fp.hooks.map((h) => (
                    <li key={h.id} className="flex flex-wrap gap-x-3 gap-y-0.5">
                      <span className="text-redlog-text">{h.name}</span>
                      <span className="break-all font-mono text-redlog-text-dim">{h.files.join(', ')}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {fp.causeBridgeUnreadable.length > 0 && (
              <p role="alert" data-testid="local-footprint-bridge-unreadable" className="break-all text-redlog-text">
                {t('settings.footprint.causeUnreadable', { files: fp.causeBridgeUnreadable.join(', ') })}
              </p>
            )}
            {fp.causeBridgeFailed.map((f) => (
              <p key={f.file} role="alert" data-testid="local-footprint-bridge-failed" className="break-all text-redlog-text">
                {t('settings.footprint.causeFailed', { file: f.file, reason: f.reason })}
              </p>
            ))}
            {fp.hookDir && <p className="text-redlog-text-dim">{t('settings.footprint.hookDir', { dir: fp.hookDir })}</p>}
            {(fp.systemCa ?? []).length > 0 && (
              <ul data-testid="local-footprint-system-ca" className="space-y-2">
                {(fp.systemCa ?? []).map((e) => (
                  <li key={`${e.store}:${e.sha1}`} className="space-y-1.5">
                    <p className="break-all text-redlog-text">{t(`settings.footprint.systemCa.${e.store}`, { date: formatDateTime(e.at, { year: true }), sha1: e.sha1 })}</p>
                    {e.unconfirmed && <p data-testid="local-footprint-system-ca-unconfirmed" className="text-redlog-warn">{t('settings.ownBrowser.installUnconfirmed')}</p>}
                    {removingCa === e.sha1 ? (
                      <div data-testid="local-footprint-system-ca-confirm" className="space-y-2">
                        <p className="text-redlog-text">{t('settings.footprint.systemCaConfirm', { sha1: e.sha1 })}</p>
                        <div className="flex gap-2">
                          <Button level="danger" disabled={caBusy} data-testid="local-footprint-system-ca-remove-confirm" onClick={() => void removeCa(e.sha1)}>
                            {t('settings.footprint.systemCaRemoveConfirm')}
                          </Button>
                          <Button level="secondary" disabled={caBusy} onClick={() => setRemovingCa(null)}>{t('common.cancel')}</Button>
                        </div>
                      </div>
                    ) : (
                      <Button level="secondary" data-testid="local-footprint-system-ca-remove" disabled={caBusy || fp.systemCaStore !== e.store} onClick={() => setRemovingCa(e.sha1)}>
                        {t('settings.footprint.systemCaRemove')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {fp.causeScripts && <p className="text-redlog-text-dim">{t('settings.footprint.causeScripts', { dir: fp.causeScripts })}</p>}
            {fp.ca && (
              <div data-testid="local-footprint-ca" className="space-y-1.5">
                <p className="text-redlog-text">{t('settings.footprint.ca', { sha1: fp.ca.sha1 })}</p>
                <div className="flex items-start gap-2">
                  <code className="min-w-0 flex-1 break-all rounded border border-redlog-border bg-redlog-bg px-2 py-1 font-mono text-redlog-text-dim">{fp.ca.untrust}</code>
                  <CopyButton text={fp.ca.untrust} />
                </div>
              </div>
            )}
            {files.length > 0 && (confirming ? (
              <div data-testid="local-footprint-confirm" className="space-y-2 border-t border-redlog-border-subtle pt-3">
                <p className="text-redlog-text">{t('settings.footprint.confirm', { count: files.length })}</p>
                <div className="flex gap-2">
                  <Button level="danger" disabled={restoring} data-testid="local-footprint-restore-confirm" onClick={() => void restore()}>
                    {t('settings.footprint.restoreConfirm')}
                  </Button>
                  <Button level="secondary" disabled={restoring} onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
                </div>
              </div>
            ) : (
              <Button level="secondary" data-testid="local-footprint-restore" onClick={() => setConfirming(true)}>{t('settings.footprint.restore')}</Button>
            ))}
          </>
        )}
      </div>
    </FieldGroup>
  )
}
