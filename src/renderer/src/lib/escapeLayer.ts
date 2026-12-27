import { escapeLayerAbove } from './escapeStack'

// One Escape closes one layer (UI v2 spec §12.3).
//
// @deprecated New surfaces register on the Escape stack instead
// (useEscapeLayer in lib/escapeStack.ts). This stays for the non-modal
// surfaces that still listen on the window themselves (the Timeline keys, the
// replay drawer, the filter panel): they ask it first and leave an Escape that
// a layer above has already answered, that arrives while a modal dialog is
// open, or that a layer on the stack above the Inspector (a menu, a dialog, the
// recording popover, a selection) is there to take.
export function escapeBelongsAbove(e: KeyboardEvent): boolean {
  if (e.defaultPrevented) return true
  if (escapeLayerAbove(6)) return true
  if (typeof document === 'undefined') return false
  return Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')).some((dialog) => {
    for (let node: Element | null = dialog; node; node = node.parentElement) {
      if (node.hasAttribute('hidden') || node.hasAttribute('inert')) return false
      const style = getComputedStyle(node)
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
    }
    return true
  })
}
