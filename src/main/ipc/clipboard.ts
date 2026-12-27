import { clipboard } from 'electron'
import type { GatedIpc } from './gate'

// The renderer cannot use `navigator.clipboard`: main/index.ts installs a
// permission handler that grants geolocation and nothing else, and Chromium
// routes `clipboard-sanitized-write` / `clipboard-read` through it. Every
// in-app Copy button therefore rejected — silently, because the call sites
// dropped the promise. Main-process `clipboard` has no permission gate and no
// document-focus requirement, so copy works from a settings panel the same as
// from the Timeline.
export function registerClipboardIpc(ipc: GatedIpc): void {
  ipc.handle('clipboard:writeText', (_e, text: unknown) => {
    if (typeof text !== 'string') return false
    try {
      clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  })

  ipc.handle('clipboard:readText', () => {
    try {
      return clipboard.readText()
    } catch {
      return ''
    }
  })
}
