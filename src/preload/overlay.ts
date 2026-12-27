import { contextBridge, ipcRenderer as electronIpc } from 'electron'
import { gatedIpc } from './gated-ipc'

// #315 item 9: the overlay's invokes meet the gate's refusals as the main
// window's do (gated-ipc.ts).
const ipcRenderer = gatedIpc(electronIpc)

export interface IPStatus {
  externalIP: string | null
  internalIP: string | null
  ipSafety: 'safe' | 'exposed' | 'unknown'
  lastCheck: number
  error: string | null
  link?: { type: 'wifi' | 'wired' | 'tunnel' | 'unknown'; name: string }
}

contextBridge.exposeInMainWorld('redlog', {
  ip: {
    getStatus: (): Promise<IPStatus> => ipcRenderer.invoke('ip:getStatus'),
    onStatus: (callback: (status: IPStatus) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, status: IPStatus) =>
        callback(status)
      ipcRenderer.on('ip:status', handler)
      return () => ipcRenderer.removeListener('ip:status', handler)
    }
  },
  recording: {
    get: (): Promise<boolean> => ipcRenderer.invoke('recording:get'),
    onChange: (cb: (recording: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, r: boolean) => cb(r)
      ipcRenderer.on('recording:changed', handler)
      return () => ipcRenderer.removeListener('recording:changed', handler)
    }
  },
  pivots: {
    getActive: (): Promise<Array<{ via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }>> =>
      ipcRenderer.invoke('pivots:getActive'),
    onChange: (cb: (pivots: Array<{ via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }>) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, p: Array<{ via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }>) => cb(p)
      ipcRenderer.on('pivots:changed', handler)
      return () => ipcRenderer.removeListener('pivots:changed', handler)
    }
  },
  config: {
    /** The HUD's settings as the window should show them now. */
    getPrefs: (): Promise<unknown> => ipcRenderer.invoke('overlay:getPrefs'),
    onShowMark: (cb: (show: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, show: boolean): void => cb(show)
      ipcRenderer.on('overlay:showMark', handler)
      return () => ipcRenderer.removeListener('overlay:showMark', handler)
    },
    onFlashExposed: (cb: (on: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, on: boolean): void => cb(on)
      ipcRenderer.on('overlay:flashExposed', handler)
      return () => ipcRenderer.removeListener('overlay:flashExposed', handler)
    },
    onScale: (cb: (n: number) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, n: number): void => cb(n)
      ipcRenderer.on('overlay:scale', handler)
      return () => ipcRenderer.removeListener('overlay:scale', handler)
    },
    onEmphasizeIp: (cb: (on: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, on: boolean): void => cb(on)
      ipcRenderer.on('overlay:emphasizeIp', handler)
      return () => ipcRenderer.removeListener('overlay:emphasizeIp', handler)
    },
    // Pass-through style: whether the window is click-through now (an exposed
    // IP suspends the setting), and the opacity setting for it, so the
    // renderer can dim non-critical UI while keeping the external IP readable.
    onPassThrough: (cb: (on: boolean, opacity: number) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, on: boolean, opacity: number): void => cb(on, opacity)
      ipcRenderer.on('overlay:passThrough', handler)
      return () => ipcRenderer.removeListener('overlay:passThrough', handler)
    }
  },
  overlay: {
    autosize: (height: number, width?: number) => ipcRenderer.send('overlay:autosize', height, width),
    hide: () => ipcRenderer.send('overlay:hide'),
    // §8: turn pass-through ON from the HUD's own action row. Turning it off is
    // ⌘⇧P / the menu bar — once on, the HUD is click-through, so this button
    // can only enable it (main owns the exits).
    setPassThrough: (on: boolean) => ipcRenderer.send('overlay:setPassThrough', on),
    /** Opens the full marker dialog in the main window (raises + focuses it). */
    quickMark: () => ipcRenderer.send('overlay:quickMark'),
    /** Saves a marker timed at `at` (when "Add marker" was clicked), without raising the main window. */
    beginMarker: (): Promise<string | null> => ipcRenderer.invoke('overlay:beginMarker'),
    addMarker: (input: { title?: string; notes?: string; at?: number; bind?: string }): Promise<{ ok: boolean; id?: string; reason?: 'project-changed' }> =>
      ipcRenderer.invoke('overlay:addMarker', input),
    /** Give focus back to the window the operator was in before the HUD form. */
    releaseFocus: () => ipcRenderer.send('overlay:releaseFocus'),
    mouseEnter: () => ipcRenderer.send('overlay:mouseEnter'),
    mouseLeave: () => ipcRenderer.send('overlay:mouseLeave'),
    onInteractive: (cb: (interactive: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, v: boolean) => cb(v)
      ipcRenderer.on('overlay:interactive', handler)
      return () => ipcRenderer.removeListener('overlay:interactive', handler)
    }
  }
})
