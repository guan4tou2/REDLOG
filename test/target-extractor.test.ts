import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest'
import {
  registerTargetExtractors, unregisterTargetExtractors,
  extractTargetWithProvenance, firstSimpleCommand, _listExternalTargetExtractors
} from '../src/core/target-extractor'
import { loadBuiltinTargetExtractors, unloadBuiltinTargetExtractors } from './helpers/builtin-extractors'

const extractedHost = (command: string): string | null => extractTargetWithProvenance(command).host

// E1 Option B: built-ins are the bundled pack now, not in core — load it the
// way the plugin runtime does at startup so these behaviour guards still hold.
beforeAll(() => { loadBuiltinTargetExtractors() })
afterAll(() => { unloadBuiltinTargetExtractors() })

describe('extractTargetWithProvenance host extraction', () => {
  it('extracts host from ssh command', () => {
    expect(extractedHost('ssh user@10.0.0.1')).toBe('10.0.0.1')
    expect(extractedHost('ssh admin@target.example.com')).toBe('target.example.com')
  })

  it('extracts host from nmap command', () => {
    expect(extractedHost('nmap -sV 192.168.1.1')).toBe('192.168.1.1')
    expect(extractedHost('nmap -A target.com')).toBe('target.com')
  })

  it('extracts host from curl with URL', () => {
    expect(extractedHost('curl https://api.example.com/path')).toBe('api.example.com')
    expect(extractedHost('curl http://10.0.0.1:8080/api')).toBe('10.0.0.1')
  })

  it('extracts host from sqlmap', () => {
    expect(extractedHost('sqlmap -u "http://vuln.site/page?id=1"')).toBe('vuln.site')
  })

  it('extracts host from ffuf', () => {
    expect(extractedHost('ffuf -u https://target.com/FUZZ -w wordlist.txt')).toBe('target.com')
  })

  it('extracts host from gobuster', () => {
    expect(extractedHost('gobuster dir -u http://10.0.0.5 -w list.txt')).toBe('10.0.0.5')
  })

  it('extracts host from nikto', () => {
    expect(extractedHost('nikto -h target.example.com')).toBe('target.example.com')
  })

  it('extracts host from hydra', () => {
    expect(extractedHost('hydra -l admin -P pass.txt 10.0.0.1 ssh')).toBe('10.0.0.1')
  })

  it('extracts host from ping', () => {
    expect(extractedHost('ping 8.8.8.8')).toBe('8.8.8.8')
    expect(extractedHost('ping google.com')).toBe('google.com')
  })

  it('extracts host from scp', () => {
    expect(extractedHost('scp file.txt user@10.0.0.1:/tmp/')).toBe('10.0.0.1')
  })

  it('extracts host from nuclei', () => {
    expect(extractedHost('nuclei -u https://target.com -t cves/')).toBe('target.com')
  })

  it('extracts host from impacket', () => {
    expect(extractedHost('impacket-psexec admin@10.0.0.1')).toBe('10.0.0.1')
  })

  it('extracts RHOSTS from metasploit set command', () => {
    expect(extractedHost('set RHOSTS 10.0.0.0/24')).toBe('10.0.0.0/24')
  })

  it('returns null for commands without targets', () => {
    expect(extractedHost('ls -la')).toBeNull()
    expect(extractedHost('cat /etc/passwd')).toBeNull()
    expect(extractedHost('whoami')).toBeNull()
  })

  it('extracts from unknown command with URL', () => {
    expect(extractedHost('xh https://api.target.com/v1')).toBe('api.target.com')
  })

  // v0.6.64 regression tests — fallback must NOT run DOMAIN_RE across arbitrary
  // shell strings, otherwise dotted identifiers like `json.dumps` land in the
  // targets panel as if they were hosts.
  describe('unknown-command fallback (://-scheme required)', () => {
    it('does not treat python module-paths as targets', () => {
      expect(extractedHost('python -c "import json.dumps"')).toBeNull()
      expect(extractedHost('python3 -m http.server')).toBeNull()
    })

    it('does not treat sourced hook paths as targets', () => {
      expect(extractedHost('source ~/.redlog/shell-bash-hook.sh')).toBeNull()
      expect(extractedHost('. /opt/hooks/wrapper.sh')).toBeNull()
    })

    it('does not treat filenames-with-extensions as targets', () => {
      expect(extractedHost('cat notes.txt')).toBeNull()
      expect(extractedHost('open report.pdf')).toBeNull()
    })

    it('still extracts host when an unknown command carries an http(s) URL', () => {
      expect(extractedHost('xh https://api.target.com/v1')).toBe('api.target.com')
      expect(extractedHost('unknown-tool http://192.168.1.1:8080/foo')).toBe('192.168.1.1')
    })
  })

  describe('empty / degenerate / huge input', () => {
    it('empty and whitespace-only commands return null', () => {
      expect(extractedHost('')).toBeNull()
      expect(extractedHost('   ')).toBeNull()
      expect(extractedHost('\t\n')).toBeNull()
    })

    it('finishes quickly on a large command string', () => {
      const noise = 'a'.repeat(50_000)
      const start = Date.now()
      // Unknown command with no URL — must not run DOMAIN_RE across the 50K blob.
      expect(extractedHost(`echo ${noise}`)).toBeNull()
      expect(Date.now() - start).toBeLessThan(200)
    })

    it('accepts commands whose target has an unusual port suffix', () => {
      expect(extractedHost('ssh admin@target.example.com')).toBe('target.example.com')
      // scp with :path — capture stops before the colon.
      expect(extractedHost('scp file.txt operator@10.1.2.3:/tmp/x')).toBe('10.1.2.3')
    })
  })

  describe('plugin-contributed extractors', () => {
    afterEach(() => {
      unregisterTargetExtractors('unit-x')
      unregisterTargetExtractors('unit-bad')
    })

    it('registered plugin patterns win over the built-in list', () => {
      // Built-in `nmap` extraction would pick the IP; the plugin extractor gets
      // to shadow it because externalPatterns are tried first.
      const n = registerTargetExtractors('unit-x', [
        { cmd: '^nmap\\s', extract: 'plugin-target-([a-z0-9]+)' }
      ])
      expect(n.accepted).toBe(1)
      expect(n.rejected).toEqual([])
      expect(extractedHost('nmap plugin-target-alpha01 10.0.0.9')).toBe('alpha01')
    })

    it('bad regex is skipped and named, the count reflects only what compiled', () => {
      const n = registerTargetExtractors('unit-bad', [
        { cmd: '[unterminated', extract: '.*' },
        { cmd: '^unit-good\\s', extract: '(\\S+)$' }
      ])
      expect(n.accepted).toBe(1)
      // #348: a rule that did not compile is named, not dropped in silence.
      expect(n.rejected).toHaveLength(1)
      expect(n.rejected[0].name).toBe('[unterminated#0')
      expect(n.rejected[0].reason).toMatch(/regular expression/)
      expect(extractedHost('unit-good end-token')).toBe('end-token')
    })

    it('unregistering an unknown plugin id is a no-op (idempotent)', () => {
      expect(() => unregisterTargetExtractors('never-registered')).not.toThrow()
    })

    it('re-registering with the same id appends without corrupting later lookups', () => {
      registerTargetExtractors('unit-x', [{ cmd: '^rescan\\s', extract: '--to\\s+(\\S+)' }])
      registerTargetExtractors('unit-x', [{ cmd: '^rescan\\s', extract: '--to\\s+(\\S+)' }])
      // Two identical entries; both fire but return the same thing.
      expect(extractedHost('rescan --to host.local')).toBe('host.local')
      unregisterTargetExtractors('unit-x')
      // After unregister, plugin no longer contributes — fallback fires.
      expect(extractedHost('rescan --to host.local')).toBeNull()
    })
  })

  describe('v0.9.1 attribution: extractTargetWithProvenance', () => {
    afterEach(() => {
      unregisterTargetExtractors('audit-ext')
      unregisterTargetExtractors('twin-x')
      unregisterTargetExtractors('twin-y')
    })

    it('plugin match carries pluginId + extractorName (default `cmd#N`)', () => {
      registerTargetExtractors('audit-ext', [
        { cmd: '^myscan\\s', extract: '--host\\s+(\\S+)' },
        { cmd: '^myscan2\\s', extract: '--host\\s+(\\S+)', name: 'myscan2-target', description: 'v2 rule' }
      ])
      const first = extractTargetWithProvenance('myscan --host 10.0.0.9')
      expect(first.host).toBe('10.0.0.9')
      expect(first.pluginId).toBe('audit-ext')
      expect(first.extractorName).toBe('^myscan\\s#0')

      const second = extractTargetWithProvenance('myscan2 --host 10.0.0.10')
      expect(second.host).toBe('10.0.0.10')
      expect(second.extractorName).toBe('myscan2-target')
    })

    it('built-in match returns NO pluginId/extractorName (chain-shape stable)', () => {
      const r = extractTargetWithProvenance('ssh user@10.0.0.1')
      expect(r.host).toBe('10.0.0.1')
      expect(r.pluginId).toBeUndefined()
      expect(r.extractorName).toBeUndefined()
    })

    it('two plugins with the same cmd matcher are distinguishable', () => {
      registerTargetExtractors('twin-x', [
        { cmd: '^dualscan\\s', extract: 'xhost=(\\S+)', name: 'x-rule' }
      ])
      registerTargetExtractors('twin-y', [
        { cmd: '^dualscan\\s', extract: 'yhost=(\\S+)', name: 'y-rule' }
      ])
      // Plugin registration order = match order. twin-x registered first, so
      // when both patterns could match, x wins. But a command that only has
      // yhost= should still attribute to twin-y since its extract regex fires.
      const rx = extractTargetWithProvenance('dualscan xhost=a.example.com')
      expect(rx.pluginId).toBe('twin-x')
      expect(rx.extractorName).toBe('x-rule')
      // For y-only pattern, twin-x's cmd matches but its extract regex won't
      // — so it falls through to twin-y.
      const ry = extractTargetWithProvenance('dualscan yhost=b.example.com')
      expect(ry.pluginId).toBe('twin-y')
      expect(ry.extractorName).toBe('y-rule')
    })

    it('_listExternalTargetExtractors snapshot exposes name + description', () => {
      registerTargetExtractors('audit-ext', [
        { cmd: '^foo\\s', extract: '--t\\s+(\\S+)', name: 'foo-rule', description: 'internal fooer' }
      ])
      const list = _listExternalTargetExtractors().filter((p) => p.pluginId === 'audit-ext')
      expect(list.length).toBe(1)
      expect(list[0].extractorName).toBe('foo-rule')
      expect(list[0].description).toBe('internal fooer')
      expect(list[0].cmd).toBe('^foo\\s')
      expect(list[0].extract).toBe('--t\\s+(\\S+)')
    })

    it('returns host and provenance through the canonical result shape', () => {
      registerTargetExtractors('audit-ext', [
        { cmd: '^probe\\s', extract: '(\\S+)$' }
      ])
      expect(extractedHost('probe target.example')).toBe('target.example')
      expect(extractedHost('ssh user@10.0.0.1')).toBe('10.0.0.1')
      expect(extractedHost('nothing here')).toBeNull()
    })
  })
})


describe('E1: plugins can use a named strategy, not just a regex', () => {
  afterEach(() => unregisterTargetExtractors('p1'))
  it('a strategy-based extractor gets the same mechanism as the built-ins', () => {
    // A bespoke scanner whose target is the last IP/domain — a single capture
    // group could not express "last, skipping flags", but the strategy can.
    registerTargetExtractors('p1', [{ cmd: '^myscanner\\s', strategy: 'lastIpOrDomain', name: 'myscanner' }])
    const r = extractTargetWithProvenance('myscanner --aggressive -p1-65535 10.10.11.24')
    expect(r.host).toBe('10.10.11.24')
    expect(r.pluginId).toBe('p1')
  })
  it('a plain {cmd,extract} regex extractor still works', () => {
    registerTargetExtractors('p1', [{ cmd: '^zap\\s', extract: '--target (\\S+)' }])
    expect(extractTargetWithProvenance('zap --target app.example.com').host).toBe('app.example.com')
  })
  it('an unknown strategy is rejected by name, not crashed', () => {
    const n = registerTargetExtractors('p1', [{ cmd: '^x\\s', strategy: 'nope' }])
    expect(n.accepted).toBe(0)
    expect(n.rejected[0].reason).toContain('unknown strategy')
  })
})

describe('simple command targets (#858)', () => {
  it.each([
    ['finds an nmap target after changing directory', 'cd /tmp && nmap -sV 127.0.0.1', '127.0.0.1'],
    ['finds an SSH target after echo', 'echo done && ssh admin@198.51.100.7', '198.51.100.7'],
    ['unwraps sudo', 'sudo nmap -sS 10.0.0.9', '10.0.0.9'],
    ['unwraps sudo with a switch', 'sudo -E nmap -sS 10.0.0.9', '10.0.0.9'],
    ['unwraps time', 'time nmap 10.0.0.9', '10.0.0.9'],
    ['ignores the proxy environment assignment', 'HTTPS_PROXY=http://127.0.0.1:8080 curl https://example.com/', 'example.com'],
    ['ignores an nmap output file after the target', 'nmap 10.0.0.1 -oN scan.txt', '10.0.0.1'],
    ['does not treat an nmap input file as a target', 'nmap -iL targets.txt', null],
    ['ignores a spaced redirection', 'nmap 10.0.0.9 > scan.log', '10.0.0.9'],
    ['ignores a pipeline output file', 'nmap 10.0.0.9 | tee out.txt', '10.0.0.9'],
    ['ignores a file read in the next command', 'nmap 10.0.0.9; cat scan.txt', '10.0.0.9'],
    ['ignores an SSH key file', 'ssh -i key.pem target.example.com', 'target.example.com'],
    ['ignores a curl output file', 'curl -o page.html example.com', 'example.com'],
    ['does not expand a loop variable', 'for h in a b; do curl http://$h/; done', null],
    ['does not expand a URL host variable', 'curl http://$TARGET/login', null],
    ['does not resolve a variable from an assignment', 'TARGET=10.0.0.9 nmap $TARGET', null],
    ['keeps the target after an nmap output file', 'nmap -oN scan.txt 10.0.0.1', '10.0.0.1'],
    ['keeps the destination after an SSH key file', 'ssh -i key.pem root@10.0.0.9', '10.0.0.9'],
    ['keeps the URL after a wget output file', 'wget -O index.html http://example.com/', 'example.com'],
    ['keeps the hydra target after the password file', 'hydra -l admin -P rockyou.txt 10.0.0.9 ssh', '10.0.0.9'],
    ['keeps the ping target before echo', 'ping -c 1 10.0.0.9 && echo up', '10.0.0.9'],
    ['keeps the nmap target after a switch', 'nmap -A target.com', 'target.com'],
    ['does not treat a listener port as a target', 'nc -lvnp 4444', null],
    ['does not infer a target for an unknown script', 'python3 exploit.py 10.0.0.9', null],
    ['does not infer a target for grep', 'grep -r password notes.txt', null],
    ['keeps a quoted header together', 'curl -H "Host: a.example.com" http://10.0.0.1/', '10.0.0.1'],
    ['does not split on a quoted semicolon', "echo 'before; nmap wrong.example'; nmap right.example", 'right.example'],
    ['does not split on a double-quoted semicolon', 'echo "before; nmap wrong.example"; nmap right.example', 'right.example'],
    ['does not split on an escaped semicolon', 'echo before\\; nmap wrong.example; nmap right.example', 'right.example'],
    ['does not enter nested command substitutions', 'echo "$(printf "%s" "$(echo x; curl http://wrong.example)")"; nmap right.example', 'right.example'],
    ['does not enter a backtick substitution', 'echo `echo x; curl http://wrong.example`; nmap right.example', 'right.example'],
    ['does not enter a substitution containing a URL', 'echo $(curl http://wrong.example)', null],
    ['uses the first valid target in a pipeline', 'nmap first.example |& curl http://second.example', 'first.example'],
    ['tries the next segment when a bundled row yields nothing', 'nmap -iL targets.txt || curl http://next.example', 'next.example'],
    ['keeps the matching bundled row authoritative for its segment', 'sqlmap http://ignored.example; ssh user@next.example', 'next.example'],
    ['unwraps sudo with an option value', 'sudo -u root nmap 10.0.0.9', '10.0.0.9'],
    ['unwraps nohup before a background operator', 'nohup nmap 10.0.0.9 &', '10.0.0.9'],
    ['unwraps nested prefixes after leading redirection', '<in.txt env -u PROXY NAME=value nice -n 5 timeout --signal=TERM 2s sudo -En nmap 10.0.0.9', '10.0.0.9'],
    ['skips a wrapper segment with an ambiguous option', 'sudo --unknown http://ignored.example; nmap next.example', 'next.example'],
    ['strips descriptor redirections without splitting', 'nmap 2>&1 <in.txt 10.0.0.9>>scan.log &>out.log', '10.0.0.9'],
    ['strips the opening parenthesis of a subshell', '(nmap example.com)', 'example.com'],
    ['finds a command after a newline and reserved word', 'if false\nthen nmap 10.0.0.9; fi', '10.0.0.9'],
    ['prefers the SSH destination over the jump flag value', 'ssh -J jump.example.com target.example.com', 'target.example.com'],
    ['prefers a scan target over a DNS flag value', 'nmap --dns-servers 8.8.8.8 target.com', 'target.com'],
    ['uses the recorded SSH destination after jump options', 'ssh -J hop@first.example,hop@second.example ops@target.example', 'target.example'],
    ['treats the recorded SSH proxy option as opaque', 'ssh -o "ProxyCommand=fixture hop@jump.example" ops@target.example', 'target.example'],
    ['handles attached SSH options and a URI destination', 'ssh -oProxyJump=hop@jump.example ssh://ops@[2001:db8::1]:2222', '2001:db8::1'],
    ['uses the SSH destination before arguments of the recorded remote command', 'ssh -vT target.example fixture ops@later.example', 'target.example'],
    ['leaves an incomplete SSH jump unassigned', 'ssh -J hop@jump.example', null],
    ['reads the underlying tool’s destination when a wrapper was recorded', 'proxychains4 -f "fixture config" curl https://target.example/api', 'target.example'],
    ['keeps an SSH jump separate from the wrapped destination', 'proxychains -q ssh -J hop@jump.example ops@target.example', 'target.example'],
    ['ignores unknown options with ambiguous arguments', 'proxychains --unknown relay.example fixture', null],
    ['ignores a quoted option file path', 'ssh -i "key dir/example.sh"', null],
    ['keeps a ccTLD in a possible option value', 'nmap -A example.sh', 'example.sh'],
    ['does not turn a glob into a literal target by taking a substring', 'nmap *.example.com', null],
    ['rejects expansion in explicit flag values', 'nikto -h $TARGET; nmap next.example', 'next.example'],
    ['rejects expansion in the unknown-tool URL fallback', 'tool http://${TARGET}.example/path', null],
    ['detects the out-of-scope host after cd', 'cd loot && curl http://203.0.113.50/x', '203.0.113.50'],
    ['keeps the host of a bare browser URL with shell punctuation', 'https://example.com/a;b|c?q=1&next=2', 'example.com']
  ])('%s', (_name, command, expected) => {
    expect(extractedHost(command)).toBe(expected)
  })

  it('bounds how many simple commands it examines', () => {
    expect(extractedHost('true; '.repeat(31) + 'nmap example.com')).toBe('example.com')
    expect(extractedHost('true; '.repeat(32) + 'nmap example.com')).toBeNull()
  })

  it('finishes 10,000 extractions of a 200-character compound command within one second', () => {
    const suffix = ' && curl http://203.0.113.50/x'
    const command = 'cd loot && echo '.padEnd(200 - suffix.length, 'a') + suffix
    let host: string | null = null
    const start = performance.now()
    for (let i = 0; i < 10_000; i++) host = extractedHost(command)
    expect(performance.now() - start).toBeLessThan(1000)
    expect(host).toBe('203.0.113.50')
  })
})

// Found in review of the change above: the same fault (something that is not
// the target named as the target) in four more places.
describe('what a command is sent through, signed in as, or reads from is not its target (#858)', () => {
  it.each([
    // The operator's own proxy (Burp on 127.0.0.1:8080) is not the target.
    ['skips the URL of curl -x', 'curl -x http://127.0.0.1:8080 https://target.example.com/login', 'target.example.com'],
    ['skips the URL of --proxy before a switch', 'curl --proxy http://127.0.0.1:8080 -k https://target.example.com/', 'target.example.com'],
    ['skips the URL of a trailing -x', 'curl -k https://target.example.com/ -x http://127.0.0.1:8080', 'target.example.com'],
    ['skips --proxy=URL', 'curl --proxy=http://127.0.0.1:8080 https://target.example.com/', 'target.example.com'],
    ['skips a proxy given as host:port', 'curl -x 127.0.0.1:8080 -k target.example.com', 'target.example.com'],
    ['skips http_proxy=URL in an option value', 'wget -e use_proxy=yes -e http_proxy=http://127.0.0.1:8080 http://target.example.com/', 'target.example.com'],
    ['skips the nmap proxy list', 'nmap --proxies http://127.0.0.1:8080 -Pn 10.0.0.9', '10.0.0.9'],
    ['names no target when the proxy is the only host', 'curl -x http://127.0.0.1:8080', null],
    ['still reads a URL that follows a switch', 'curl -k https://target.example.com/', 'target.example.com'],
    ['still reads --url=URL', 'tool --url=http://target.example.com/', 'target.example.com'],
    // user:password@ in front of the host.
    ['reads the host past credentials in the URL', 'curl http://admin:secret@10.0.0.9/admin', '10.0.0.9'],
    ['reads the host past a user in the URL', 'curl https://admin@target.example.com/', 'target.example.com'],
    ['is not misled by an @ in the path', 'curl http://target.example.com/users/@me', 'target.example.com'],
    ['reads -u credentials as credentials', 'curl -u admin:secret http://10.0.0.9/admin', '10.0.0.9'],
    // Half of a bracketed IPv6 literal is not a target.
    ['names no target for a bracketed IPv6 URL', 'curl http://[::1]:8080/', null],
    // More option files.
    ['does not treat a host list as a target', 'nmap -iL targets.lst', null],
    ['does not treat a grepable output file as a target', 'nmap -oG scan.gnmap', null],
    ['does not treat a wordlist path as a target', 'gobuster dir -w /usr/share/wordlists/dirb/common.txt', null],
    // A here-document feeds the command in front of it.
    ['reads the command a here-document feeds', 'ssh user@10.0.0.1 <<EOF', '10.0.0.1'],
    ['does not read a here-document body', 'cat <<EOF\ncurl http://wrong.example/\nEOF', null]
  ])('%s', (_name, command, expected) => {
    expect(extractedHost(command)).toBe(expected)
  })
})

describe('user extractors on compound commands', () => {
  afterEach(() => unregisterTargetExtractors('compound-user'))

  it('gives a whole-line rule first chance at a compound command', () => {
    registerTargetExtractors('compound-user', [{
      cmd: '^nmap first\\.example && tool\\s',
      extract: '--target (\\S+)',
      name: 'whole-line'
    }])
    expect(extractTargetWithProvenance('nmap first.example && tool --target custom.example')).toEqual({
      host: 'custom.example', pluginId: 'compound-user', extractorName: 'whole-line'
    })
  })

  it.each(['cd x && ', 'sudo '])('tries an anchored user row on the simple command after %s', (prefix) => {
    registerTargetExtractors('compound-user', [{ cmd: '^tool\\s', extract: '--target (\\S+)', name: 'tool' }])
    expect(extractTargetWithProvenance(prefix + 'tool --target custom.example')).toEqual({
      host: 'custom.example', pluginId: 'compound-user', extractorName: 'tool'
    })
  })

  it.each(['$', '`', '*', '?', '{', '}', '<', '>', '(', ')', "'", '"', ' '])(
    'discards a user result containing %j',
    (character) => {
      registerTargetExtractors('compound-user', [{ cmd: '^tool\\s', extract: '--target (x.+y)$' }])
      expect(extractTargetWithProvenance(`tool --target x${character}y`)).toEqual({ host: null })
    }
  )
})

describe('firstSimpleCommand', () => {
  it('starts at the program, past assignments, reserved words and known wrappers', () => {
    expect(firstSimpleCommand('FOO=1 make all')).toBe('make all')
    expect(firstSimpleCommand('  sudo vim x  ')).toBe('vim x')
  })

  it('is the first command of a compound line', () => {
    expect(firstSimpleCommand('cd /tmp && ls')).toBe('cd /tmp')
  })

  it('is null for a line that cannot be read or has no command', () => {
    expect(firstSimpleCommand('echo "unclosed')).toBeNull()
    expect(firstSimpleCommand('')).toBeNull()
  })
})
