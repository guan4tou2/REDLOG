import net from 'node:net'

/** True when something accepts a TCP connection at `host:port` within
 *  `timeoutMs`. C2.1's port 8080 probe: the connection is closed as soon as it
 *  opens and no byte is written, so the listener sees a connect and a close. */
export function isListening(host: string, port: number, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    let done = false
    const finish = (open: boolean): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      resolve(open)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}
