import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { writeClipboard } from '../lib/clipboard'
import { Button, FIELD_FOCUS_RING } from './Button'

/** Keep the local account name out of screenshots until the path is requested. */
export function LocalPath({ path, t, testId, children }: {
  path: string
  t: (key: string) => string
  testId?: string
  children?: ReactNode
}): JSX.Element {
  const [copy, setCopy] = useState<'idle' | 'pending' | 'done' | 'failed'>('idle')
  const attempt = useRef(0)
  const details = useRef<HTMLDetailsElement>(null)
  // Disclosure and clipboard feedback apply only to the path the user saw.
  useLayoutEffect(() => {
    attempt.current++
    setCopy('idle')
    const panel = details.current
    if (!panel?.open) return
    if (panel.contains(document.activeElement)) panel.querySelector('summary')?.focus()
    panel.open = false
  }, [path])
  const copyPath = async (): Promise<void> => {
    if (copy === 'pending') return
    const id = ++attempt.current
    setCopy('pending')
    const copied = await writeClipboard(path)
    if (id === attempt.current) setCopy(copied ? 'done' : 'failed')
  }
  return (
    <details ref={details} className="min-w-0 text-xs" onToggle={e => {
      if (!e.currentTarget.open) {
        attempt.current++
        setCopy('idle')
      }
    }}>
      <summary className={`w-fit min-h-8 content-center cursor-pointer text-redlog-text-dim ${FIELD_FOCUS_RING}`}>{t('localPath.show')}</summary>
      <p tabIndex={0} className={`my-1 max-h-[min(6rem,14vh)] overflow-auto break-all select-text font-mono text-redlog-text ${FIELD_FOCUS_RING}`}><span data-testid={testId}>{path}</span></p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="compact" level="quiet" aria-disabled={copy === 'pending'}
          className="aria-disabled:cursor-wait aria-disabled:opacity-40" onClick={() => void copyPath()}>
          {t('localPath.copy')}
        </Button>
        {children}
        {copy === 'failed' && <span role="alert" className="text-redlog-danger">{t('common.copyFailed')}</span>}
        {copy === 'done' && <span role="status" className="text-redlog-text">{t('toast.copied')}</span>}
      </div>
    </details>
  )
}
