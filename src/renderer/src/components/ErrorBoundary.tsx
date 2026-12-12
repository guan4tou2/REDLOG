import { TriangleAlert } from 'lucide-react'
import { Component, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { buildDiagnostics } from '../lib/diagnostics'
import { writeClipboard } from '../lib/clipboard'
import { Button } from './Button'

const ISSUE_URL = 'https://github.com/guan4tou2/REDLOG/issues/new'
type ActionState = 'idle' | 'pending' | 'failed' | 'done'

interface Props {
  children: ReactNode
  label?: string
  /** Where "back to safety" goes. Omitted for the outermost boundary. */
  onGoHome?: () => void
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  // "Go home" and the sidebar change `label`, not this component, so without
  // this the crash screen stayed up under the new view's name and only Retry
  // could clear it.
  componentDidUpdate(prev: Props): void {
    if (prev.label !== this.props.label && this.state.error) this.setState({ error: null })
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <FatalScreen
          error={this.state.error}
          label={this.props.label}
          onRetry={() => this.setState({ error: null })}
          onGoHome={this.props.onGoHome}
        />
      )
    }
    return this.props.children
  }
}

// A function component so the crash screen can use hooks — chiefly `useI18n`,
// which a class cannot reach. The boundary itself has to stay a class; React
// still has no hook for `getDerivedStateFromError`.
function FatalScreen({ error, label, onRetry, onGoHome }: {
  error: Error
  label?: string
  onRetry: () => void
  onGoHome?: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [copy, setCopy] = useState<ActionState>('idle')
  const [issue, setIssue] = useState<ActionState>('idle')

  const diagnostics = showDiagnostics ? buildDiagnostics({
    version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
    platform: window.redlog?.platform ?? 'unknown',
    view: label ?? 'unknown',
    error
  }) : null

  async function copyPreview(): Promise<void> {
    if (copy === 'pending' || diagnostics === null) return
    setCopy('pending')
    setCopy(await writeClipboard(diagnostics) ? 'done' : 'failed')
  }

  async function openIssue(): Promise<void> {
    if (issue === 'pending') return
    setIssue('pending')
    try {
      const result = await window.redlog.app.openExternal(ISSUE_URL)
      setIssue(result.ok ? 'done' : 'failed')
    } catch {
      setIssue('failed')
    }
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto p-pad select-text">
      <div className="flex min-h-full min-w-0 flex-col items-center justify-center gap-3 text-center">
        <div className="text-redlog-danger" aria-hidden><TriangleAlert size={20} strokeWidth={1.5} /></div>
        <p className="text-redlog-text text-sm font-medium">
          {t('fatal.title', { view: label ?? t('fatal.thisView') })}
        </p>
        <p className="text-redlog-text-dim text-xs max-w-md">{t('fatal.why')}</p>

        <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
          <Button level="primary" onClick={onRetry}>{t('fatal.retry')}</Button>
          {onGoHome && (
            <Button level="quiet" onClick={onGoHome}>{t('fatal.goHome')}</Button>
          )}
          <Button
            level="quiet"
            onClick={() => setShowDiagnostics((v) => !v)}
            aria-expanded={showDiagnostics}
          >
            {t('fatal.diagnostics')}
          </Button>
        </div>

        {diagnostics !== null && (
          <div className="w-full max-w-xl text-left mt-1">
            <p className="text-xs text-redlog-text-dim mb-1.5">{t('fatal.scrubbed')}</p>
            <pre
              tabIndex={0}
              role="region"
              aria-label={t('fatal.diagnostics')}
              className="max-h-56 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded border border-redlog-border bg-redlog-bg p-3 text-xs font-mono text-redlog-text-dim"
            >
              {diagnostics}
            </pre>
            {copy === 'failed' && <p role="alert" className="mt-2 text-xs text-redlog-danger">{t('common.copyFailed')}</p>}
            {copy === 'done' && <p role="status" className="mt-2 text-xs text-redlog-text">{t('toast.copied')}</p>}
            {issue === 'failed' && <p role="alert" className="mt-2 text-xs text-redlog-danger">{t('fatal.openIssueFailed')}</p>}
            <div className="flex flex-wrap gap-2 mt-2">
              <Button level="secondary" disabled={copy === 'pending'} onClick={() => void copyPreview()}>
                {t('fatal.copy')}
              </Button>
              <Button level="quiet" disabled={issue === 'pending'} onClick={() => void openIssue()}>{t('fatal.openIssue')}</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
