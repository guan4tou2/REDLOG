import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NetworkInterfaceInfo } from 'os'

// readSystemResolvers (src/main/services/system-dns.ts) with dns and os scripted.

const h = vi.hoisted(() => ({
  servers: [] as string[] | 'throw',
  ifaces: {} as Record<string, Array<Partial<NetworkInterfaceInfo>>>,
  constructed: 0
}))

vi.mock('dns', () => ({
  Resolver: class {
    constructor() { h.constructed++ }
    getServers(): string[] {
      if (h.servers === 'throw') throw new Error('boom')
      return h.servers
    }
  }
}))

vi.mock('os', () => ({ networkInterfaces: () => h.ifaces }))

import { readSystemResolvers } from '../src/main/services/system-dns'

const up = [{ address: '192.0.2.10', family: 'IPv4', internal: false }] as Array<Partial<NetworkInterfaceInfo>>
const loopbackOnly = { lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] } as Record<string, Array<Partial<NetworkInterfaceInfo>>>

beforeEach(() => {
  h.servers = []
  h.ifaces = { eth0: up }
  h.constructed = 0
})

describe('readSystemResolvers', () => {
  it('keeps IPv4 only, sorted and deduplicated', () => {
    h.servers = ['10.0.0.9', '2001:db8::1', '10.0.0.2', '[2001:db8::2]:53', '10.0.0.9', '::1']
    expect(readSystemResolvers()).toEqual(['10.0.0.2', '10.0.0.9'])
  })

  it('strips a port from an IPv4 entry', () => {
    h.servers = ['10.0.0.2:5353', '10.0.0.2', '10.0.0.3:53']
    expect(readSystemResolvers()).toEqual(['10.0.0.2', '10.0.0.3'])
  })

  it('a lone 127.0.0.1 with no interface up is the c-ares fallback: no resolvers', () => {
    h.servers = ['127.0.0.1']
    h.ifaces = loopbackOnly
    expect(readSystemResolvers()).toEqual([])
  })

  it('an interface holding only link-local addresses is not up: the lone 127.0.0.1 is still the fallback', () => {
    h.servers = ['127.0.0.1']
    h.ifaces = {
      'Wi-Fi': [
        { address: '169.254.17.4', family: 'IPv4', internal: false },
        { address: 'fe80::1c2d:3e4f:5a6b:7c8d', family: 'IPv6', internal: false }
      ]
    }
    expect(readSystemResolvers()).toEqual([])
  })

  it('a lone 127.0.0.1 with an interface up is a real local resolver', () => {
    h.servers = ['127.0.0.1']
    expect(readSystemResolvers()).toEqual(['127.0.0.1'])
  })

  it('127.0.0.1 beside another resolver is kept even when offline', () => {
    h.servers = ['127.0.0.1', '10.0.0.2']
    h.ifaces = loopbackOnly
    expect(readSystemResolvers()).toEqual(['10.0.0.2', '127.0.0.1'])
  })

  it('a throw is not a reading', () => {
    h.servers = 'throw'
    expect(readSystemResolvers()).toBeNull()
  })

  it('constructs a new Resolver on every call', () => {
    readSystemResolvers()
    readSystemResolvers()
    readSystemResolvers()
    expect(h.constructed).toBe(3)
  })
})
