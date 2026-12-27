import { lazy, Suspense } from 'react'
import { Modal } from '../Modal'
import { useI18n } from '../../i18n'
import { useLayoutBelow } from '../../hooks/useNarrowViewport'
import type { SettingsPage } from '../Settings'

const Settings = lazy(() => import('../Settings'))

/**
 * Settings as a sheet over the view on screen (UI v2 spec §3.3f): `⌘,`, the
 * top bar's control and every link to a settings group open it, and closing
 * it leaves the view as it was. A modal dialog, so it is step 2 of the Escape
 * stack (§12.3) and returns focus to what opened it (Modal).
 *
 * Closing unmounts the form. An edit still being saved is kept and written
 * for its project, as it was when Settings was a page (Settings.tsx,
 * parkedDrafts).
 */
export function SettingsSheet({ open, projectId, request, onClose }: {
  open: boolean
  projectId: string
  request: { page: SettingsPage; scopeCandidate?: string; sourceId?: string } | null
  onClose: () => void
}): JSX.Element | null {
  const { t } = useI18n()
  // Under 960 px the sheet takes the window, below the title bar's caption
  // area (spec §8.5); above it, a centred panel with the view around it.
  const narrow = useLayoutBelow(960)
  return (
    <Modal open={open} onClose={onClose} label={t('sidebar.settings')} testId="settings-sheet"
      backdropClassName={`fixed inset-0 z-40 flex bg-black/60 pt-caption ${narrow ? 'items-stretch' : 'items-center justify-center p-pad'}`}
      panelClassName={`flex flex-col min-h-0 bg-redlog-bg border border-redlog-border shadow-xl ${narrow ? 'w-full h-full' : 'w-[min(1120px,100%)] h-[min(860px,100%)] rounded-lg'}`}>
      <Suspense fallback={<div className="flex-1" aria-hidden />}>
        <Settings key={projectId} request={request} onClose={onClose} />
      </Suspense>
    </Modal>
  )
}
