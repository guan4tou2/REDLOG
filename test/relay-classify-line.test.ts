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
    // #134: man opens a pager on a terminal, so it is native like less.
    ['make && man ls', 'native'],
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
    // `>& word` is a dup only when the word is a descriptor; a file name takes
    // both streams, so nothing is left for the relay to hold (#855).
    ['ls >& out.txt', 'redirected'],
    ['ls >&out.txt', 'redirected'],
    ['ls 1>&out.txt', 'redirected'],
    ['ls >&2', 'relayed'],
    ['ls >&-', 'relayed'],
    ['ls 2>&1', 'relayed'],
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
    ['echo hi | echo "unbalanced', 'native'],
    ['bash', 'native'],
    ['zsh -d', 'native'],
    ['/bin/sh -i', 'native'],
    ['bash --noprofile --rcfile "$HOME/.bashrc"', 'native'],
    ['bash --init-file "file name" -i', 'native'],
    ['zsh -o monitor', 'native'],
    ['bash -s arg', 'native'],
    ["bash -c 'echo x'", 'relayed'],
    ["zsh -lc 'echo x'", 'relayed'],
    ["zsh -c 'echo x >out'", 'relayed'],
    ['sh script.sh', 'relayed'],
    ['bash script.sh', 'relayed'],
    ['bash -- script.sh', 'relayed'],
    ['echo x | bash', 'relayed'],
    ['echo x | env VAR=1 bash', 'relayed'],
    ["bash <<<'echo x'", 'relayed'],
    ["bash<<<'echo x'", 'relayed'],
    ['bash 0< script.sh', 'relayed'],
    ['bash 0<&3', 'relayed'],
    ['bash 2> errors.txt', 'native'],
    ['bash > output.txt', 'redirected'],
    ['cd /tmp; bash', 'native'],
    ["cd /tmp; bash -c 'echo x'", 'relayed'],
    ['sudo -s', 'native'],
    ['sudo -i', 'native'],
    ['sudo -u alice -s', 'native'],
    ['sudo -n true', 'relayed'],
    ['su', 'native'],
    ['su -', 'native'],
    ['su - alice', 'native'],
    ["su alice -c 'echo x'", 'relayed'],
    ['env VAR=1 bash', 'native'],
    ['exec bash', 'native'],
    // An `exec` with no command re-points the shell's own descriptors: the
    // adapter must not save and restore them around it.
    ['exec 2>>err.log', 'native'],
    ['exec 2>&1', 'native'],
    ['exec 3<&0', 'native'],
    ['exec 2>>"a b.log" 4<in', 'native'],
    ['echo before; exec 2>>err.log', 'native'],
    ["exec bash -c 'echo x'", 'relayed']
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
