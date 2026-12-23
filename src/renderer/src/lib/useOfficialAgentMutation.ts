import { useCallback, useState } from 'react'
import { confirmGraded } from '../components/ConfirmDialog'

type T = (key: string, vars?: Record<string, string | number>) => string

/** `title` and `detail` are the words both pages show for the same refusal. */
export type OfficialAgentOutcome = { ok: true } | { ok: false; title: string; detail: string }

/** Removing is machine-wide: say what stops and what stays before it happens.
 *  One dialog, so the Plugins page and the tool's own row ask the same thing. */
export function confirmOfficialAgentRemoval(t: T): Promise<boolean> {
  return confirmGraded({
    title: t('settings.agents.removeTitle'),
    message: t('settings.agents.removeWhy'),
    level: 'plain',
    confirmLabel: t('settings.agents.removeConfirm'),
    cancelLabel: t('common.cancel'),
    consequences: [t('settings.agents.removeStops'), t('settings.agents.removeKeeps')]
  })
}

/** The one place an official AI integration is installed or removed.
 *
 *  The Plugins page and the AI agent capture page both call this, so the IPC,
 *  the busy state and the failure words exist once. `refresh` re-reads what
 *  main now says; the button stays busy until it has finished, so what is drawn
 *  afterwards is the read-back state and not the button pressed. */
export function useOfficialAgentMutation(t: T): {
  /** The kind being changed, or null. */
  pending: string | null
  mutate: (op: 'install' | 'uninstall', kind: string, name: string, refresh: () => Promise<void>) => Promise<OfficialAgentOutcome>
} {
  const [pending, setPending] = useState<string | null>(null)
  const mutate = useCallback(async (op: 'install' | 'uninstall', kind: string, name: string, refresh: () => Promise<void>): Promise<OfficialAgentOutcome> => {
    setPending(kind)
    const title = t(op === 'install' ? 'plugins.integration.installFailed' : 'plugins.integration.removeFailed', { name })
    let outcome: OfficialAgentOutcome = { ok: true }
    try {
      const plugins = window.redlog.plugins
      const result = await (op === 'install' ? plugins.installOfficialAgent(kind) : plugins.uninstallOfficialAgent(kind))
      if (!result.ok) outcome = { ok: false, title, detail: result.error }
    } catch (e) {
      outcome = { ok: false, title, detail: e instanceof Error ? e.message : String(e) }
    }
    try { await refresh() } finally { setPending((current) => (current === kind ? null : current)) }
    return outcome
  }, [t])
  return { pending, mutate }
}
