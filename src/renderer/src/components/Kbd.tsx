import { formatAccelerator } from '../lib/shortcuts'
import { isMac } from '../lib/platform'

// B9: a shortcut drawn next to the thing it does, so the key is learned where
// the action is taken. One look for every such hint: the sidebar's ⌘N box,
// without the fixed column width.

/** `aria-keyshortcuts` spells keys the DOM way: Meta on macOS, Control
 *  elsewhere, and the rest by name. */
export function ariaKeys(accelerator: string): string {
  return accelerator.split('+').map((p) => p === 'CommandOrControl' ? (isMac ? 'Meta' : 'Control') : p).join('+')
}

/** The key, drawn the platform's way. Hidden from assistive technology: the
 *  control it sits on carries `aria-keyshortcuts`, so it is not read twice. */
export function Kbd({ accelerator, className = '' }: { accelerator: string; className?: string }): JSX.Element {
  return (
    <kbd aria-hidden="true" className={`inline-block rounded border border-redlog-border-subtle px-1 text-xs font-mono tabular-nums text-redlog-text-faint ${className}`}>
      {formatAccelerator(accelerator, isMac)}
    </kbd>
  )
}
