// @vitest-environment jsdom
//
// C3.2(b)1: a body the capture limits did not keep is shown as such, with its
// type, size and SHA-256, instead of the generic "not captured" line.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { HttpDetail } from '../src/renderer/src/components/HttpDetail'

const SHA = 'cd'.repeat(32)
const RESPONSE = {
  subtype: 'http_response', flow_id: 'f1', status: 200, content_length: 2 * 1024 * 1024,
  response_headers: [['Content-Type', 'image/jpeg']],
  response_body: { data: '', encoding: 'base64', size: 2 * 1024 * 1024, sha256: SHA, truncated: false, skipped: 'binary-type', content_type: 'image/jpeg' }
}

function bridge(): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform: 'darwin',
    clipboard: { writeText: vi.fn(async () => true) },
    events: { queryByFlowId: vi.fn(async () => []), streamCompletion: vi.fn(async () => null) },
    httpBody: { read: vi.fn(async () => null) },
    content: { list: vi.fn(async () => ({ ok: true, value: [] })), read: vi.fn(async () => ({ ok: false })) }
  }
}

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

describe('a body skipped by the capture limits', () => {
  it.each([['en', 'skipped by the capture limits'], ['zh-TW', '依設定中的擷取上限略過']])('%s: names its type, size and SHA-256, and not "not captured"', async (locale, words) => {
    localStorage.setItem('redlog-locale', locale)
    bridge()
    render(<I18nProvider><HttpDetail projectId="project" data={RESPONSE} eventId="self" /></I18nProvider>)
    const line = await screen.findByTestId('http-body-skipped')
    expect(line.textContent).toContain(words)
    expect(line.textContent).toContain('image/jpeg')
    expect(line.textContent).toContain('2.0 MB')
    expect(line.textContent).toContain(SHA)
    expect(document.body.textContent).not.toMatch(/response body not captured|未擷取回應主體/)
  })
})
