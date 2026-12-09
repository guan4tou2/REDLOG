import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { classifyRequestInitiator } from '../src/core/http-browser-own'

const UA = ['User-Agent', 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0']
type Pair = readonly [string, string]
const h = (...pairs: Pair[]): Pair[] => pairs

describe('classifyRequestInitiator', () => {
  it.each<[string, unknown, string]>([
    ['Firefox-style own request, no Sec-Fetch at all', h(UA, ['Accept', '*/*']), 'own'],
    ['Chrome-style own request', h(UA, ['Sec-Fetch-Site', 'none'], ['Sec-Fetch-Mode', 'no-cors'], ['Sec-Fetch-Dest', 'empty']), 'own'],
    ['own request with an Origin header', h(UA, ['Origin', 'https://x.example'], ['Sec-Fetch-Site', 'none']), 'own'],
    ['typed navigation', h(UA, ['Sec-Fetch-Dest', 'document'], ['Sec-Fetch-User', '?1'], ['Sec-Fetch-Site', 'none']), 'page'],
    ['subresource with a Referer', h(UA, ['Referer', 'https://x.example/']), 'page'],
    ['cross-site fetch without a Referer', h(UA, ['Sec-Fetch-Site', 'cross-site']), 'page'],
    ['same-origin fetch', h(UA, ['Sec-Fetch-Site', 'same-origin']), 'page'],
    ['navigate mode with Dest empty and site none', h(UA, ['Sec-Fetch-Mode', 'navigate'], ['Sec-Fetch-Dest', 'empty'], ['Sec-Fetch-Site', 'none']), 'own'],
    ['Dest document alone', h(UA, ['Sec-Fetch-Dest', 'document']), 'page'],
    ['Sec-Fetch-User alone', h(UA, ['Sec-Fetch-User', '?1']), 'page'],
    ['typed address over plain HTTP, where no Sec-Fetch-* is sent', h(UA, ['Accept', 'text/html'], ['Upgrade-Insecure-Requests', '1']), 'page'],
    ['curl', h(['User-Agent', 'curl/8.4.0']), 'not-browser'],
    ['no User-Agent', h(['Accept', '*/*']), 'not-browser'],
    ['a User-Agent that only contains Mozilla/', h(['User-Agent', 'x Mozilla/5.0']), 'not-browser'],
    ['odd header-name casing', h(['uSeR-aGeNt', 'mozilla/5.0 x'], ['SEC-FETCH-SITE', 'NONE'], ['rEfErEr', 'https://x.example/']), 'page'],
    ['odd casing, own', h(['USER-AGENT', 'MOZILLA/5.0 x'], ['SEC-FETCH-SITE', 'None']), 'own'],
    ['not an array', { 'User-Agent': 'Mozilla/5.0' }, 'not-browser'],
    ['null', null, 'not-browser'],
    ['a string', 'Mozilla/5.0', 'not-browser'],
    ['pairs of the wrong length', [['User-Agent'], ['User-Agent', 'Mozilla/5.0', 'x']], 'not-browser'],
    ['non-string values', [['User-Agent', 5], [7, 'Mozilla/5.0']], 'not-browser'],
    ['a malformed pair beside a good one', [null, 'x', ['User-Agent', 'Mozilla/5.0']], 'own']
  ])('%s', (_name, headers, expected) => {
    expect(classifyRequestInitiator(headers)).toBe(expected)
  })
})

requires('better-sqlite3').describe('browserOwnHostCandidates', () => {
  let dir: string
  let db: typeof import('../src/core/db/index')
  let own: typeof import('../src/core/http-browser-own')
  let fixture: typeof import('./helpers/timeline-query-fixture')
  let n = 0

  const request = (host: string, headers: unknown, table: 'events' | 'events_logged' = 'events_logged'): void =>
    fixture.insertFixtureRow({
      id: `r${++n}`, table, timestamp: n, agentType: 'scanner', subtype: 'http_request_start',
      operatorId: 'op', targetId: host, data: { host, ...(headers === undefined ? {} : { request_headers: headers }) }
    })
  const command = (target: string): void =>
    fixture.insertFixtureRow({
      id: `c${++n}`, table: 'events', timestamp: n, agentType: 'shell', subtype: 'command_start',
      operatorId: 'op', targetId: target, data: { command: 'curl x', detectedTarget: target }
    })

  beforeEach(async () => {
    db = await import('../src/core/db/index')
    own = await import('../src/core/http-browser-own')
    fixture = await import('./helpers/timeline-query-fixture')
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-own-'))
    db.initDB(dir)
    db.bindDBEngagement('eng-1')
    n = 0
  })
  afterEach(() => {
    db.closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('lists hosts whose every request was the browser own, busiest first then by name', () => {
    for (let i = 0; i < 3; i++) request('Telemetry.Example', h(UA))
    request('b.example', h(UA)); request('a.example', h(UA))
    request('a.example', h(UA), 'events')
    expect(own.browserOwnHostCandidates()).toEqual([
      { host: 'telemetry.example', requests: 3 },
      { host: 'a.example', requests: 2 },
      { host: 'b.example', requests: 1 }
    ])
  })

  it('drops a host with one page request, one curl request, or one row without headers', () => {
    for (let i = 0; i < 4; i++) request('page.example', h(UA))
    request('page.example', h(UA, ['Referer', 'https://page.example/']))
    for (let i = 0; i < 4; i++) request('curl.example', h(UA))
    request('curl.example', h(['User-Agent', 'curl/8.4.0']))
    request('bare.example', h(UA)); request('bare.example', undefined)
    request('only.example', h(UA))
    expect(own.browserOwnHostCandidates()).toEqual([{ host: 'only.example', requests: 1 }])
  })

  it('drops a host a shell command named as its target, in any casing or with a port', () => {
    request('named.example', h(UA)); request('ported.example', h(UA)); request('free.example', h(UA))
    command('Named.Example'); command('ported.example:8080')
    expect(own.browserOwnHostCandidates()).toEqual([{ host: 'free.example', requests: 1 }])
  })

  it('never offers captured text that a rule list would read as a pattern', () => {
    request('*.target.example', h(UA)); request('10.0.0.0/8', h(UA)); request('a b.example', h(UA))
    request('x'.repeat(254), h(UA)); request('plain.example', h(UA))
    expect(own.browserOwnHostCandidates()).toEqual([{ host: 'plain.example', requests: 1 }])
  })

  it('counts the spellings of one host together, so a page request under one spelling settles the other', () => {
    request('Dotted.Example.', h(UA)); request('dotted.example', h(UA))
    request('mixed.example.', h(UA)); request('mixed.example', h(UA, ['Referer', 'https://mixed.example/']))
    expect(own.browserOwnHostCandidates()).toEqual([{ host: 'dotted.example', requests: 2 }])
  })

  it('skips rows with an empty host and answers an empty project with an empty list', () => {
    expect(own.browserOwnHostCandidates()).toEqual([])
    request('', h(UA))
    expect(own.browserOwnHostCandidates()).toEqual([])
  })
})
