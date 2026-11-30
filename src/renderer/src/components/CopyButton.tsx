// A Copy button that says whether it copied (UI/UX audit F7).
//
// Setup screens ask the operator to copy install commands, the nonce command
// and CA commands. The buttons called writeClipboard and changed nothing on
// screen, so there was no telling whether it worked. writeClipboard reports
// the outcome precisely so a caller can show it (lib/clipboard.ts).

import { useEffect, useState } from 'react'
import { useI18n } from '../i18n'
import { writeClipboard } from '../lib/clipboard'
import { toast } from './Toast'
import { Button, type ButtonLevel } from './Button'

const SHOWN_MS = 1500

export function CopyButton({ text, label, level = 'quiet', className, size, title }: {
  /** A lazy provider can report its own error and return null to skip the write. */
  text: string | (() => Promise<string | null>)
  /** defaults to "Copy" */
  label?: string
  level?: ButtonLevel
  className?: string
  size?: 'normal' | 'compact'
  title?: string
}): JSX.Element {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const [preparing, setPreparing] = useState(false)
  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), SHOWN_MS)
    return () => clearTimeout(id)
  }, [copied])

  const copy = async (): Promise<void> => {
    if (typeof text === 'function') setPreparing(true)
    try {
      const value = typeof text === 'string' ? text : await text()
      if (value === null) return
      if (await writeClipboard(value)) setCopied(true)
      else toast(t('common.copyFailed'), { type: 'error', why: t('transcript.copyFailedWhy') })
    } finally {
      if (typeof text === 'function') setPreparing(false)
    }
  }

  return (
    <Button level={level} size={size} title={title} className={className} disabled={preparing} onClick={() => void copy()} data-copied={copied ? 'true' : 'false'}>
      {/* The live region announces the change to screen readers too. */}
      <span aria-live="polite">{copied ? `✓ ${t('common.copied')}` : (label ?? t('firstRun.copy'))}</span>
    </Button>
  )
}
