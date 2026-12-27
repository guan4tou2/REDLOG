// #315 item 9: the one ipcRenderer both preloads (the main window's and the
// overlay's) use. Every invoke goes through refusingInvoke: in a bundle view
// a `deny` channel answers `view-read-only`, and after a breach every channel
// answers `ipc-gate-breached`, in place of its own shape; both reject, so each
// caller meets them on its failure path. A breach is also announced to the
// page as a DOM event (GATE_BREACHED_EVENT), which crosses the context
// bridge's isolation, so the page can say it even when a caller caught the
// rejection. The listeners pass through unchanged.

import type { IpcRenderer, IpcRendererEvent } from 'electron'
import { refusingInvoke, GATE_BREACHED_EVENT } from '../core/gate-refusal'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Listener = (event: IpcRendererEvent, ...args: any[]) => void

export function gatedIpc(electronIpc: IpcRenderer) {
  return {
    invoke: refusingInvoke((channel: string, ...args: unknown[]) => electronIpc.invoke(channel, ...args), (refused) => {
      if (refused === 'ipc-gate-breached' && typeof window !== 'undefined') window.dispatchEvent(new Event(GATE_BREACHED_EVENT))
    }),
    on: (channel: string, listener: Listener) => electronIpc.on(channel, listener),
    removeListener: (channel: string, listener: Listener) => electronIpc.removeListener(channel, listener),
    send: (channel: string, ...args: unknown[]) => electronIpc.send(channel, ...args),
  }
}
