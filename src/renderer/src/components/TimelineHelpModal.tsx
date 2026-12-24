import { timelineShortcuts } from '../lib/shortcuts'
import { ShortcutsHelpModal } from './ShortcutsHelpModal'

interface TimelineHelpModalProps {
  open: boolean
  onClose: () => void
  isMac: boolean
  t: (key: string, vars?: Record<string, string | number>) => string
}

/** The Timeline's `?`: its own keys, then the app's, in the one panel every
 *  page opens. */
export function TimelineHelpModal({ open, onClose, isMac, t }: TimelineHelpModalProps): JSX.Element | null {
  return <ShortcutsHelpModal open={open} onClose={onClose} isMac={isMac} t={t} page={timelineShortcuts(isMac)} testId="timeline-help" />
}
