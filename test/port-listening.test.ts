// C2.1: the 8080 probe connects and closes, and sends nothing.
import net from 'node:net'
import { describe, expect, it } from 'vitest'
import { isListening } from '../src/main/services/port-listening'

describe('isListening', () => {
  it('says true for a listener, which receives a connection and no bytes', async () => {
    let received = 0
    const server = net.createServer()
    const closed = new Promise<void>((resolve) => {
      server.on('connection', (socket) => {
        socket.on('data', (chunk) => { received += chunk.length })
        socket.on('close', () => resolve())
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as net.AddressInfo).port
    expect(await isListening('127.0.0.1', port)).toBe(true)
    await closed
    expect(received).toBe(0)
    await new Promise((resolve) => server.close(resolve))
  })

  it('says false for a port nothing listens on', async () => {
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as net.AddressInfo).port
    await new Promise((resolve) => server.close(resolve))
    expect(await isListening('127.0.0.1', port)).toBe(false)
  })
})
