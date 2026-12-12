import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect } from 'vitest'
import { requires } from './helpers/requires'
import { getActiveBrowserTab, setCdpPort } from '../src/main/services/cdp-connector'

requires('listen').it('distinguishes an unresponsive CDP endpoint from a responding tab on retry', async () => {
  let respond = false
  const server = createServer((_request, response) => {
    if (respond) response.end(JSON.stringify([{ type: 'page', title: 'Recovered', url: 'about:blank' }]))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    setCdpPort((server.address() as AddressInfo).port)
    expect(await getActiveBrowserTab()).toMatchObject({ connected: false, timedOut: true })
    respond = true
    const result = await getActiveBrowserTab()
    expect(result).toMatchObject({ connected: true, title: 'Recovered' })
    expect(result.timedOut).toBeUndefined()
  } finally {
    setCdpPort(9222)
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

// #99: the mark form's port is the project's setting, and 0 means RedLog reads
// no port it did not open -- not "fall back to 9222".
requires('listen').it('reads no debugging port when the port is 0', async () => {
  const hits: string[] = []
  const server = createServer((request, response) => {
    hits.push(request.url ?? '')
    response.end(JSON.stringify([{ type: 'page', title: 'Not ours', url: 'about:blank' }]))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    setCdpPort((server.address() as AddressInfo).port)
    expect(await getActiveBrowserTab()).toMatchObject({ connected: true, title: 'Not ours' })
    hits.length = 0
    setCdpPort(0)
    expect(await getActiveBrowserTab()).toEqual({ url: null, title: null, connected: false, port: 0 })
    expect(hits).toEqual([])
  } finally {
    setCdpPort(9222)
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
