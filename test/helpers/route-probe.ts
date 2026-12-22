// A `dgram` stand-in for the route probe in
// src/main/services/primary-interface.ts, which asks the kernel for the default
// route's source address by connecting a UDP socket and reading its local end.
//
// Use it from a hoisted mock, with the script in `vi.hoisted`:
//
//   const route = vi.hoisted(() => ({ routed: null, mode: 'answer', sockets: 0, open: 0, sends: 0 }))
//   vi.mock('dgram', async () => (await import('./helpers/route-probe')).dgramDouble(route))

export interface RouteScript {
  /** The source address the kernel would pick; `null` is a machine with no route out. */
  routed: string | null
  /** `answer`  connect completes (or fails, when `routed` is null)
   *  `hang`    connect never calls back
   *  `error`   the socket emits `error` and connect never calls back
   *  `throw`   createSocket itself throws */
  mode: 'answer' | 'hang' | 'error' | 'throw'
  /** Sockets created, sockets not yet closed, and datagrams sent. */
  sockets: number
  open: number
  sends: number
}

export const routeScript = (): RouteScript => ({ routed: null, mode: 'answer', sockets: 0, open: 0, sends: 0 })

export function resetRoute(script: RouteScript): void {
  Object.assign(script, routeScript())
}

export function dgramDouble(script: RouteScript): Record<string, unknown> {
  const createSocket = (): unknown => {
    if (script.mode === 'throw') throw new Error('socket: operation not permitted')
    script.sockets++
    script.open++
    let onError: ((e: Error) => void) | null = null
    return {
      on: (event: string, fn: (e: Error) => void) => { if (event === 'error') onError = fn },
      connect: (_port: number, _address: string, cb: (err?: Error) => void) => {
        if (script.mode === 'hang') return
        if (script.mode === 'error') { queueMicrotask(() => onError?.(new Error('bind EACCES'))); return }
        queueMicrotask(() => cb(script.routed ? undefined : new Error('connect ENETUNREACH')))
      },
      address: () => ({ address: script.routed ?? '0.0.0.0', family: 'IPv4', port: 50000 }),
      send: () => { script.sends++ },
      close: () => { script.open-- }
    }
  }
  return { default: { createSocket }, createSocket }
}
