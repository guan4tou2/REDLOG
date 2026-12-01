import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const relay = fileURLToPath(new URL('../hooks/redlog-relay.py', import.meta.url))

describe('relay classification of a command line', () => {
  let python: string
  let home: string

  beforeAll(() => {
    const interpreter = ['python3', 'python'].find((name) => {
      const probe = spawnSync(name, ['-c', 'print(1)'], { encoding: 'utf8' })
      return probe.status === 0 && probe.stdout.trim() === '1'
    })
    if (!interpreter) throw new Error('No working Python interpreter found (tried python3 and python)')
    python = interpreter
    home = mkdtempSync(join(tmpdir(), 'redlog-relay-classify-'))
  })

  afterAll(() => {
    if (home) rmSync(home, { recursive: true, force: true })
  })

  it.each([
    ['echo hi | less', 'native'],
    ['echo hi 2>&1 | less', 'native'],
    ['echo hi |& less', 'native'],
    ['git log |& less -R', 'native'],
    ['man ls |&less', 'native'],
    ['cd /tmp; less f', 'native'],
    ['cd /tmp && vim x', 'native'],
    ['false || less f', 'native'],
    ['make && less log', 'native'],
    ['make && man ls', 'relayed'],
    ['ls; ssh host', 'native'],
    ['nmap 10.0.0.1 |& tee out.txt', 'relayed'],
    ['nmap 10.0.0.1 | tee out.txt', 'relayed'],
    ['echo a && echo b', 'relayed'],
    ['echo "a |& b; less"', 'relayed'],
    ['echo hi >| out.txt', 'redirected'],
    ['vim x', 'native'],
    ['sudo vim x', 'native'],
    ['less f', 'native'],
    ['ls 2>&1 | less', 'native'],
    ['ls &> out.txt', 'redirected'],
    ['nmap 10.0.0.1 2>&1', 'relayed'],
    ["echo 'a && less f'", 'relayed'],
    ['sleep 5 & less f', 'native'],
    ['nmap 10.0.0.1 &', 'relayed'],
    ['echo hi\nless f', 'native'],
    ['for f in a b; do less $f; done', 'native'],
    ['cd x && LESS=-R less f', 'native'],
    ['cd x && sudo vim f', 'native'],
    ['ssh host && echo done', 'pty'],
    ['vim x; ls', 'native'],
    ['ssh h | tee out.txt', 'native'],
    ['ssh h |\ntee out.txt', 'native'],
    ['ssh host && echo done | tee out.txt', 'native'],
    ['echo hi |& tee out.txt; less f', 'native'],
    ['echo hi && less f &>>out.txt', 'redirected'],
    ['echo hi \\; less f', 'relayed'],
    ['echo hi | echo "unbalanced', 'native']
  ])('%j → %s', (line, expected) => {
    const words = line.trim().split(/\s+/)
    const result = spawnSync(python, [
      relay, 'classify', '--home', home, '--command-line', line, '--', ...words
    ], { encoding: 'utf8' })
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe(expected)
  })
})
