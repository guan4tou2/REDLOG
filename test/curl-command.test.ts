import { describe, expect, it } from 'vitest'
import { curlCommand, recordedRequestHeaders } from '../src/renderer/src/lib/curlCommand'

// Only the shell grammar emitted by this command is accepted.
function argvOf(command: string): string[] {
  const argv: string[] = []
  let index = 0
  const separator = (): boolean => {
    if (command[index] === ' ') index++
    else if (command.startsWith('\\\n', index)) index += 2
    else return false
    return true
  }
  const invalid = (): never => { throw new Error('Invalid curl command syntax') }

  while (index < command.length) {
    if (command[index] === "'" || command.startsWith("\\'", index)) {
      let value = ''
      while (index < command.length) {
        if (command[index] === "'") {
          const end = command.indexOf("'", index + 1)
          if (end === -1) invalid()
          value += command.slice(index + 1, end)
          index = end + 1
        } else if (command.startsWith("\\'", index)) {
          value += "'"
          index += 2
        } else break
      }
      argv.push(value)
    } else {
      const bare = /^(?:curl|-X|-H|--head|--globoff|--data-raw)(?= |\\\n|$)/.exec(command.slice(index))
      if (!bare) return invalid()
      argv.push(bare[0])
      index += bare[0].length
    }

    if (index === command.length) break
    if (!separator()) invalid()
    while (separator()) { /* consume whitespace and continuations */ }
  }
  return argv
}

const URL = 'https://api.example.test/api/v2/search'
const SHELL_METACHARACTERS = '$HOME `date` \\ !'
// curl adds these headers by itself; one the recording lacks is switched off.
const OFF = ['-H', 'User-Agent:', '-H', 'Accept:']
const OFF_BODY = [...OFF, '-H', 'Content-Type:']
const TABULAR: Array<{
  name: string
  url?: string
  method: string
  headers?: unknown
  body?: string
  args: string[]
}> = [
  { name: 'GET without a body', method: 'GET', args: [...OFF] },
  { name: 'POST with a JSON body', method: 'POST', headers: [['Content-Type', 'application/json']], body: '{"q":"invoice"}',
    args: ['-H', 'Content-Type: application/json', ...OFF, '--data-raw', '{"q":"invoice"}'] },
  { name: 'PUT with a body', method: 'PUT', body: 'new', args: ['-X', 'PUT', ...OFF_BODY, '--data-raw', 'new'] },
  { name: 'DELETE without a body', method: 'DELETE', args: ['-X', 'DELETE', ...OFF] },
  { name: 'HEAD', method: 'HEAD', args: ['--head', ...OFF] },
  { name: 'POST without a body', method: 'POST', args: ['-X', 'POST', ...OFF] },
  { name: 'GET with an empty recorded body', method: 'GET', body: '', args: ['-X', 'GET', ...OFF_BODY, '--data-raw', ''] },
  { name: 'a single quote', method: 'POST', body: '{"q":"invoice\'"}', args: [...OFF_BODY, '--data-raw', '{"q":"invoice\'"}'] },
  { name: 'shell metacharacters', method: 'POST', body: SHELL_METACHARACTERS, args: [...OFF_BODY, '--data-raw', SHELL_METACHARACTERS] },
  { name: 'multiline text', method: 'POST', body: 'one\nsecond \\\nthird', args: [...OFF_BODY, '--data-raw', 'one\nsecond \\\nthird'] },
  { name: 'non-ASCII text', method: 'POST', body: '臺灣 café 🧪', args: [...OFF_BODY, '--data-raw', '臺灣 café 🧪'] },
  { name: 'empty-valued headers', method: 'GET', headers: [['X-Empty', '']], args: ['-H', 'X-Empty;', ...OFF] },
  { name: 'ordered duplicate headers with excluded names', method: 'GET',
    headers: [['X-Keep', "it's first"], [':authority', 'dont-send'], ['CoNtEnT-LeNgTh', '487'], ['x-keep', 'second']],
    args: ['-H', "X-Keep: it's first", '-H', 'x-keep: second', ...OFF] },
  { name: 'object-shaped headers', method: 'GET', headers: { 'X-List': ['first', ''], 'X-End': 'last' },
    args: ['-H', 'X-List: first', '-H', 'X-List;', '-H', 'X-End: last', ...OFF] },
  { name: 'URL with query metacharacters', method: 'GET', url: URL + "?q=it's&kind=all", args: [...OFF] },
  // Nothing is switched off when the request carried the header itself, in any case.
  { name: 'recorded headers curl would otherwise add', method: 'POST',
    headers: [['user-agent', 'sqlmap/1.8'], ['ACCEPT', 'text/html'], ['content-type', 'text/plain']], body: 'x',
    args: ['-H', 'user-agent: sqlmap/1.8', '-H', 'ACCEPT: text/html', '-H', 'content-type: text/plain', '--data-raw', 'x'] },
  // curl would read these as a range and a list and send other URLs.
  { name: 'URL with brackets and braces', method: 'GET', url: URL + '?ids[]=1&set={a,b}', args: ['--globoff', ...OFF] }
]

describe('recorded request curl arguments', () => {
  it.each(TABULAR)('round-trips $name', ({ url = URL, method, headers, body, args }) => {
    expect(argvOf(curlCommand(method, url, recordedRequestHeaders(headers)!, body))).toEqual(['curl', url, ...args])
  })

  it('uses continued lines for method, headers and body', () => {
    expect(curlCommand('PUT', URL, [['X-Test', 'yes']], 'value').split('\n')).toEqual([
      "curl '" + URL + "' \\",
      "  -X 'PUT' \\",
      "  -H 'X-Test: yes' \\",
      "  -H 'User-Agent:' \\",
      "  -H 'Accept:' \\",
      "  -H 'Content-Type:' \\",
      "  --data-raw 'value'"
    ])
  })

  it('rejects the capture marker in either header shape', () => {
    expect(recordedRequestHeaders([['x-REDLOG-truncated', '380 total, showing 250']])).toBeNull()
    expect(recordedRequestHeaders({ 'X-RedLog-Truncated': '380 total, showing 250' })).toBeNull()
  })

  it.each(['$HOME', '`date`', '"a"', ';', '|', '&', "'unterminated", '$(date)', 'word'])(
    'rejects unsupported shell syntax %s', token => {
      expect(() => argvOf("curl 'https://api.example.test' " + token)).toThrow('Invalid curl command syntax')
    }
  )
})

describe('raw HTTP request', () => {
  it('refuses a header value that would start a header of its own', async () => {
    const { rawHttpRequest } = await import('../src/renderer/src/lib/curlCommand')
    expect(rawHttpRequest('GET', 'https://h/', [['X-A', 'a\r\nX-Injected: 1']])).toBeNull()
    expect(rawHttpRequest('GET', 'not a url', [])).toBeNull()
  })

  it('drops the recorded framing and writes the length of the body given', async () => {
    const { rawHttpRequest } = await import('../src/renderer/src/lib/curlCommand')
    expect(rawHttpRequest('POST', 'http://h:8080/p', [['Transfer-Encoding', 'chunked']], 'ab'))
      .toBe('POST /p HTTP/1.1\r\nHost: h:8080\r\nContent-Length: 2\r\n\r\nab')
  })
})
