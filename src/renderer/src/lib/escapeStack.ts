// UI v2 spec §12.3: each Escape closes exactly one thing, the top one, in
// this order:
//   1. a context or dropdown menu (the terminal's shell menu included);
//   2. a dialog, the command palette, a settings or export sheet;
//   3. the recording popover;
//   4. a text field: a search or filter field (data-escape-clears) is cleared
//      first, then any field gives up focus;
//   5. the multi-select batch bar: the selection is cleared;
//   6. the right-hand Inspector.
// With focus in the terminal, Escape is the terminal's and closes nothing.
//
// A layer registers while it is open (useEscapeLayer) and unregisters when it
// closes or unmounts. Registration follows React, not the DOM, so a layer in a
// portal is a layer like any other. Of the open layers, the lowest step runs;
// within a step, the one opened last. This module decides only who answers:
// focus traps and each layer's own focus restore are unchanged.
//
// Steps 1-3 listen in the capture phase, so they answer before anything below
// them. Steps 4-6 listen in the bubble phase and leave an Escape an element
// already answered (defaultPrevented): handlers not on this stack, such as an
// expanded activity row or the terminal's search field, keep their claim.
import { useLayoutEffect, useRef } from 'react'
import { isComposing } from './ime'

export type EscapeStep = 1 | 2 | 3 | 4 | 5 | 6

interface Layer {
  step: EscapeStep
  seq: number
  onEscape: () => void
}

const layers: Layer[] = []
let nextSeq = 0
let installed = false

function top(from: number, to: number): Layer | undefined {
  let best: Layer | undefined
  for (const l of layers) {
    if (l.step < from || l.step > to) continue
    if (!best || l.step < best.step || (l.step === best.step && l.seq > best.seq)) best = l
  }
  return best
}

function inTerminal(e: KeyboardEvent): boolean {
  const at = (e.target instanceof Element ? e.target : null) ?? (typeof document !== 'undefined' ? document.activeElement : null)
  return !!at?.closest?.('.xterm')
}

const TEXT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', 'password', 'number', ''])

function textField(target: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | HTMLElement | null {
  if (target instanceof HTMLTextAreaElement) return target
  if (target instanceof HTMLInputElement) return TEXT_TYPES.has(target.type) ? target : null
  if (target instanceof HTMLElement && target.isContentEditable) return target
  return null
}

/** Clears a field the way typing would, so React's onChange sees it. */
function clearField(field: HTMLInputElement | HTMLTextAreaElement): void {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, '')
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

function relevant(e: KeyboardEvent): boolean {
  return e.key === 'Escape' && !isComposing(e) && !inTerminal(e)
}

function onCapture(e: KeyboardEvent): void {
  if (!relevant(e)) return
  const layer = top(1, 3)
  if (!layer) return
  e.preventDefault()
  e.stopPropagation()
  layer.onEscape()
}

function onBubble(e: KeyboardEvent): void {
  if (!relevant(e) || e.defaultPrevented) return
  const field = textField(e.target)
  if (field) {
    e.preventDefault()
    const clears = field.closest('[data-escape-clears]') !== null && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
    if (clears && field.value !== '') clearField(field)
    else field.blur()
    return
  }
  const layer = top(5, 6)
  if (!layer) return
  e.preventDefault()
  layer.onEscape()
}

function install(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('keydown', onCapture, true)
  window.addEventListener('keydown', onBubble)
}

/** Puts a layer on the stack; the returned function takes it off. Step 4 is
 *  built in (any focused text field) and is not registered. */
export function registerEscapeLayer(step: Exclude<EscapeStep, 4>, onEscape: () => void): () => void {
  install()
  const layer: Layer = { step, seq: ++nextSeq, onEscape }
  layers.push(layer)
  return () => {
    const i = layers.indexOf(layer)
    if (i >= 0) layers.splice(i, 1)
  }
}

/** A layer on the stack while `open` is true. `onEscape` is read when Escape
 *  arrives, so it may change between renders. */
export function useEscapeLayer(step: Exclude<EscapeStep, 4>, open: boolean, onEscape: () => void): void {
  const latest = useRef(onEscape)
  latest.current = onEscape
  install()
  // In the commit that opens the layer, so an Escape right after it lands.
  useLayoutEffect(() => {
    if (!open) return
    return registerEscapeLayer(step, () => latest.current())
  }, [step, open])
}

/** Whether a layer at a step above `step` (a lower number) is open. */
export function escapeLayerAbove(step: EscapeStep): boolean {
  return layers.some((l) => l.step < step)
}
