import { FileText } from '@phosphor-icons/react'
import { Button } from './Button'
import { useI18n } from '../i18n/I18nContext'
import { OPEN_EXPORT_EVENT } from '../lib/exportScope'

/** Opens the export dialog on Markdown for the AI session on screen (C3.3a).
 *
 *  It holds no state and assumes no layout: what is exported is the session
 *  and reading the view contributes, and the dialog shows the same preview,
 *  masking and approval as every other export. Moving it to another surface
 *  only needs that surface to keep contributing the session. */
export function SessionMarkdownExport({ disabled = false }: { disabled?: boolean }): JSX.Element {
  const { t } = useI18n()
  return (
    <Button size="compact" level="quiet" type="button" data-testid="session-markdown-export" disabled={disabled}
      title={t('transcript.exportMarkdownHint')}
      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_EXPORT_EVENT, { detail: { format: 'markdown' } }))}>
      <FileText size={14} aria-hidden className="mr-1 inline" />{t('transcript.exportMarkdown')}
    </Button>
  )
}
