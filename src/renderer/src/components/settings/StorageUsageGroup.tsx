import { useCallback, useEffect, useState } from 'react'
import { Button } from '../Button'
import { confirmGraded } from '../ConfirmDialog'
import { StagedLoading } from '../Feedback'
import { toast } from '../Toast'
import { formatSize } from '../../lib/time'
import { FieldGroup } from './SettingsShared'

// A4: where the open project's disk goes, by store, beside the budgets that
// bound it — and the one cleanup that is safe to offer by hand: the large
// sidecar files no in-scope event points at. The events stay, so the timeline
// and the hash chain do not change; the files' content can no longer be opened.

type Breakdown = NonNullable<Awaited<ReturnType<Window['redlog']['storage']['breakdown']>>>
type Translate = (key: string, vars?: Record<string, string | number>) => string

const ROWS = [
  ['database', 'settings.storage.database'],
  ['httpBodies', 'settings.storage.httpBodies'],
  ['casts', 'settings.storage.casts'],
  ['screenshots', 'settings.storage.screenshots']
] as const

export default function StorageUsageGroup({ t }: { t: Translate }): JSX.Element {
  const [usage, setUsage] = useState<Breakdown | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    const request = window.redlog.storage?.breakdown?.()
    if (!request) { setFailed(true); return }
    void request.then((u) => { setUsage(u); setFailed(u === null) }).catch(() => setFailed(true))
  }, [])
  useEffect(refresh, [refresh])

  const clean = async (): Promise<void> => {
    if (!usage || busy) return
    const { count, bytes, newestAt } = usage.large
    const size = formatSize(bytes)
    const ok = await confirmGraded({
      level: 'irreversible',
      title: t('settings.storage.cleanTitle', { count }),
      message: t('settings.storage.cleanMessage', { count, size }),
      consequences: [
        t('settings.storage.cleanKeeps'),
        t('settings.storage.cleanGone'),
        ...(usage.scoped ? [] : [t('settings.storage.cleanNoScope')])
      ],
      ackLabel: t('settings.storage.cleanAck'),
      confirmLabel: t('settings.storage.cleanConfirm', { count })
    })
    if (!ok) return
    setBusy(true)
    try {
      const r = await window.redlog.storage.cleanLarge(newestAt)
      if (r.failed > 0) toast(t('settings.storage.cleanFailed', { count: r.failed }), { type: 'error' })
      else toast(t('settings.storage.cleaned', { count: r.removed, size: formatSize(r.freedBytes) }))
    } catch (e) {
      toast(t('settings.storage.cleanFailed', { count }), { type: 'error', detail: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
      refresh()
    }
  }

  const total = usage ? usage.database + usage.httpBodies + usage.casts + usage.screenshots : 0
  return (
    <FieldGroup title={<span data-settings-key="settings.storage.title">{t('settings.storage.title')}</span>}>
      {usage === null && !failed && (
        <StagedLoading label={t('common.loading')} skeleton={<div className="h-24 rounded bg-redlog-elevated" />} />
      )}
      {failed && <p role="alert" className="text-xs text-redlog-text-dim">{t('settings.storage.failed')}</p>}
      {usage && (
        <>
          <dl data-testid="storage-breakdown" className="divide-y divide-redlog-border text-xs">
            {ROWS.map(([key, label]) => (
              <div key={key} data-store={key} className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-redlog-text-dim">{t(label)}</dt>
                <dd className="tabular-nums text-redlog-text">{formatSize(usage[key])}</dd>
              </div>
            ))}
            <div className="flex items-center justify-between gap-3 py-1.5">
              <dt className="text-redlog-text">{t('settings.storage.total')}</dt>
              <dd data-testid="storage-total" className="tabular-nums text-redlog-text">{formatSize(total)}</dd>
            </div>
          </dl>
          <div data-testid="storage-large" className="flex items-start gap-3 text-xs">
            <p className="flex-1 min-w-0 text-redlog-text-dim">
              {usage.large.count > 0
                ? t('settings.storage.large', { count: usage.large.count, size: formatSize(usage.large.bytes) })
                : t('settings.storage.noLarge')}
            </p>
            {usage.large.count > 0 && (
              <Button size="compact" level="secondary" data-testid="storage-clean" disabled={busy} onClick={() => { void clean() }}>
                {t('settings.storage.clean')}
              </Button>
            )}
          </div>
        </>
      )}
    </FieldGroup>
  )
}
