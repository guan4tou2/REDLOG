import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { useRevalidateOnFocus } from '../hooks/useRevalidateOnFocus'
import { formatSize } from '../lib/time'
import { visibleInterval } from '../lib/visibleInterval'

// An advisory on the storage volume, never a promise that a write will fit.
const WARN_BELOW = 1024 ** 3
const RECHECK_MS = 60_000

export function ProjectStorageStatus(): JSX.Element | null {
  const { t } = useI18n()
  const [available, setAvailable] = useState<number | null>()
  const generation = useRef(0)
  const pending = useRef(false)
  const refresh = async (): Promise<void> => {
    const read = window.redlog?.project?.availableBytes
    if (!read || pending.current || document.hidden) return
    pending.current = true
    const request = ++generation.current
    let bytes: number | null
    try { bytes = await read() } catch { bytes = null }
    if (request !== generation.current) return
    pending.current = false
    setAvailable(bytes !== null && Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null)
  }
  useEffect(() => {
    void refresh()
    const stop = visibleInterval(() => void refresh(), RECHECK_MS)
    return () => {
      stop()
      pending.current = false
      generation.current++
    }
  }, [])
  useRevalidateOnFocus(refresh)
  if (available === undefined || (available !== null && available >= WARN_BELOW)) return null
  return available === null
    ? <p role="status" className="shrink-0 px-pad py-1 text-xs text-redlog-text-dim">{t('project.storageUnknown')}</p>
    : <p role="alert" className="shrink-0 px-pad py-1 text-xs text-redlog-warn">{t('project.storageLow', { size: formatSize(available) })}</p>
}
