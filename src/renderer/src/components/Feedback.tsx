import { useEffect, useState, type ReactNode } from 'react'

export function SaveStatus({ state, children }: {
  state: 'saving' | 'saved' | 'failed'
  children: ReactNode
}): JSX.Element {
  const tone = state === 'failed' ? 'text-redlog-danger' : state === 'saving' ? 'text-redlog-text-dim' : 'text-redlog-safe'
  return <span role={state === 'failed' ? 'alert' : 'status'} className={`text-xs ${tone}`}>{children}</span>
}

// Shared loading indicator. Timeline, Loot, Scope and Screenshots (and before
// them Dashboard, Marks and Targets) each rolled their own — same visual, six
// implementations, and any polish had to be applied six times (audit findings
// P2 #43, #44). Matches the .animate-spin-slow ring used everywhere.
//
// The empty state that used to live beside it is `EmptyState.tsx`: the §5.4
// three-part version (what appears here, why it is empty, the next step).

export function LoadingSpinner({ label }: { label?: string } = {}): JSX.Element {
  return (
    <div className="flex-1 flex items-center justify-center gap-3 text-redlog-text-dim text-xs" role="status" aria-live="polite">
      <div className="w-6 h-6 border-2 border-redlog-border border-t-red-500 rounded-full animate-spin-slow" aria-hidden="true" />
      {label && <span>{label}</span>}
    </div>
  )
}

/** Mount only while the read is pending. Fast reads never flash an indicator. */
export function StagedLoading({ label, skeleton }: { label: string; skeleton: ReactNode }): JSX.Element | null {
  const [stage, setStage] = useState<'silent' | 'spinner' | 'skeleton'>('silent')
  useEffect(() => {
    const spinner = setTimeout(() => setStage('spinner'), 300)
    const slow = setTimeout(() => setStage('skeleton'), 2000)
    return () => {
      clearTimeout(spinner)
      clearTimeout(slow)
    }
  }, [])

  if (stage === 'silent') return null
  if (stage === 'spinner') return <LoadingSpinner label={label} />
  return (
    <div className="min-h-0 overflow-y-auto">
      <p role="status" className="mb-2 text-center text-xs text-redlog-text-dim">{label}</p>
      <div aria-hidden="true" className="motion-safe:animate-pulse">{skeleton}</div>
    </div>
  )
}
