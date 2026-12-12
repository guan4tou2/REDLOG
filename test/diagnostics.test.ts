import { describe, it, expect } from 'vitest'
import { buildDiagnostics, type DiagnosticInput } from '../src/renderer/src/lib/diagnostics'

function preview(error: DiagnosticInput['error'], view = 'Settings'): string {
  return buildDiagnostics({ version: '0.14.3', platform: 'darwin', view, error })
}

describe('diagnostics use structured fields only', () => {
  it('keeps the app, view, error class and packaged source positions across operating systems', () => {
    const stack = [
      'TypeError: private message',
      '    at UserName (/Users/Jane Example/app.asar/out/renderer/assets/private.js:42:9)',
      '    at x (C:\\Program Files\\App\\resources\\app.asar\\out\\main\\index.js:9:1)',
      '    at file:///home/jclark/app.asar/out/preload/index.mjs:1:20'
    ].join('\n')
    expect(preview({ name: 'TypeError', stack })).toBe([
      'RedLog 0.14.3', 'Platform: darwin', 'View: settings', '',
      'TypeError', '    at renderer:42:9', '    at main:9:1', '    at preload:1:20'
    ].join('\n'))
  })

  it.each([
    '/Users/jclark/notes.txt', 'D:/users/Jane%20Example/settings.json',
    'C:\\Users\\Jane Example\\private.txt', 'AB 甲乙', 'Example /a%2Bb%20%5Bx%5D/',
    'contact@example.invalid', 'https://private.invalid/p?q=private#fragment',
    'a plain message with private text', 'x\ud800', 'at /tmp/local.js:11:1',
    '    at file:///app.asar/out/renderer/private.js?query=example:7:99'
  ])('never includes unstructured data in the preview (%#)', value => {
    expect(preview({ name: value, message: value, stack: 'Error: ' + value + '\n' + value }, value))
      .toBe('RedLog 0.14.3\nPlatform: darwin\nView: unknown\n\nError')
  })

  it('handles missing or unreadable stack traces without falling back to a raw message', () => {
    expect(preview({ message: 'no stack' })).toBe(preview({}))
    expect(preview({ get stack(): string { throw Error('broken') } })).toBe(preview({}))
  })

  it('bounds the preview even on deep stacks', () => {
    const stack = '    at x (/app.asar/out/renderer/private.js:2:3)\n'.repeat(900)
    expect(preview({ stack }).match(/at renderer/g)).toHaveLength(10)
  })
})
