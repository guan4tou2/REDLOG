// @vitest-environment jsdom
//
// #176: Burp Suite or Caido in front of RedLog. The check sends one #220
// verification request through their listener; only RedLog's report for that
// nonce says the chain works. A listener that answers without forwarding is
// told apart from one that is not there.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readChainListener, type ChainCheckResult } from '../src/core/upstream-chain'
import type { HttpVerifyReport } from '../src/core/http-verify'
import { sendThroughListener } from '../src/main/services/upstream-chain-check'
import { UpstreamChainCheck } from '../src/renderer/src/components/UpstreamChainCheck'
import { I18nProvider } from '../src/renderer/src/i18n'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('readChainListener', () => {
  it.each([
    ['127.0.0.1:8080', '127.0.0.1', 8080],
    [' localhost:8081 ', 'localhost', 8081],
    ['[::1]:8080', '::1', 8080]
  ])('reads %s', (text, host, port) => {
    expect(readChainListener(text)).toEqual({ ok: true, listener: { host, port } })
  })

  it.each([['8080', 'format'], ['127.0.0.1', 'format'], ['127.0.0.1:0', 'format'], ['127.0.0.1:70000', 'format'],
    ['10.0.0.5:8080', 'notLoopback'], ['burp.example:8080', 'notLoopback'], ['', 'format']])('refuses %s as %s', (text, reason) => {
    expect(readChainListener(text)).toEqual({ ok: false, reason })
  })
})

describe('the request it sends', () => {
  it('is one absolute-form GET for the verification URL, to the listener only', async () => {
    const seen: Array<{ url?: string; host?: string; ua?: string }> = []
    const server = http.createServer((req, res) => { seen.push({ url: req.url, host: req.headers.host, ua: req.headers['user-agent'] }); res.end('ok') })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as AddressInfo
    try {
      expect(await sendThroughListener({ host: '127.0.0.1', port }, 'rv-abcdefgh1234')).toEqual({ kind: 'answered', status: 200 })
      expect(seen).toEqual([{ url: 'http://redlog.verify.invalid/rv-abcdefgh1234', host: 'redlog.verify.invalid', ua: 'RedLog-chain-check' }])
    } finally { server.close() }
  })

  it('says refused when nothing listens', async () => {
    const server = http.createServer()
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as AddressInfo
    await new Promise<void>((r) => server.close(() => r()))
    expect(await sendThroughListener({ host: '127.0.0.1', port }, 'rv-abcdefgh1234')).toEqual({ kind: 'refused' })
  })
})

function mount(answer: (nonce: string, emit: (r: HttpVerifyReport) => void) => ChainCheckResult) {
  const listeners = new Set<(r: HttpVerifyReport) => void>()
  const emit = (r: HttpVerifyReport): void => { for (const l of listeners) l(r) }
  const checkChain = vi.fn(async (nonce: string) => answer(nonce, emit))
  ;(window as unknown as { redlog: unknown }).redlog = {
    httpCapture: {
      checkChain,
      onVerify: (cb: (r: HttpVerifyReport) => void) => { listeners.add(cb); return () => listeners.delete(cb) }
    }
  }
  render(<I18nProvider><UpstreamChainCheck proxyUrl="http://127.0.0.1:6661" t={(k, v) => `${k}${v ? JSON.stringify(v) : ''}`} /></I18nProvider>)
  fireEvent.click(screen.getByTestId('upstream-chain-toggle'))
  return { checkChain, listeners }
}

const result = async (): Promise<HTMLElement> => screen.findByTestId('upstream-chain-result')

describe('the chain check', () => {
  it('shows the Burp and Caido settings with RedLog’s own listener', () => {
    mount(() => ({ result: 'proxyStopped' }))
    expect(screen.getByTestId('upstream-chain-burp').textContent).toContain('6661')
    expect(screen.getByTestId('upstream-chain-caido').textContent).toContain('127.0.0.1')
  })

  it('passes only on RedLog’s report for this nonce', async () => {
    const { checkChain, listeners } = mount((nonce, emit) => {
      emit({ scheme: 'http', nonce: 'rv-otherattempt1', receivedAt: 1 })
      emit({ scheme: 'http', nonce, userAgent: 'RedLog-chain-check', receivedAt: 2 })
      return { result: 'sent', send: { kind: 'answered', status: 200 } }
    })
    fireEvent.click(screen.getByTestId('upstream-chain-check'))
    expect((await result()).dataset.outcome).toBe('reached')
    expect(checkChain).toHaveBeenCalledWith(expect.stringMatching(/^rv-/), '127.0.0.1:8080')
    expect(listeners.size).toBe(0)
  })

  it('a listener that answers without forwarding is not a pass', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mount(() => ({ result: 'sent', send: { kind: 'answered', status: 502 } }))
    fireEvent.click(screen.getByTestId('upstream-chain-check'))
    await vi.advanceTimersByTimeAsync(3_100)
    vi.useRealTimers()
    expect((await result()).dataset.outcome).toBe('notForwarded')
  })

  it.each<[ChainCheckResult, string]>([
    [{ result: 'sent', send: { kind: 'refused' } }, 'refused'],
    [{ result: 'sent', send: { kind: 'timeout' } }, 'timeout'],
    [{ result: 'self' }, 'self'],
    [{ result: 'proxyStopped' }, 'proxyStopped'],
    [{ result: 'invalid', reason: 'notLoopback' }, 'notLoopback']
  ])('names %j', async (answer, outcome) => {
    mount(() => answer)
    fireEvent.click(screen.getByTestId('upstream-chain-check'))
    expect((await result()).dataset.outcome).toBe(outcome)
  })

  it('refuses a listener off this machine without sending anything', async () => {
    const { checkChain } = mount(() => ({ result: 'proxyStopped' }))
    fireEvent.change(screen.getByTestId('upstream-chain-listener'), { target: { value: '10.0.0.5:8080' } })
    fireEvent.click(screen.getByTestId('upstream-chain-check'))
    expect((await result()).dataset.outcome).toBe('notLoopback')
    expect(checkChain).not.toHaveBeenCalled()
    await waitFor(() => expect((screen.getByTestId('upstream-chain-check') as HTMLButtonElement).disabled).toBe(false))
  })
})
