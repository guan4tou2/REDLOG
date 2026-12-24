import { describe, expect, it } from 'vitest'
import { TUNNEL_PROGRAM_WORDS, tunnelsInCommand, type TunnelFact } from '../src/core/tunnel-command'

// #176. Every command line here is made up; the addresses are documentation
// ranges. Both syntaxes run on every OS: the syntax comes from the row's
// recorded shell, never from the machine the test runs on.

const SHELLS = ['zsh', 'powershell'] as const
const pick = (facts: TunnelFact[]): Array<Partial<TunnelFact>> =>
  facts.map(({ tool, kind, listen, target, via, background }) => ({ tool, kind, listen, target, via, background }))

describe('ssh forwards', () => {
  for (const shell of SHELLS) {
    describe(shell, () => {
      it('reads -L, -R and -D with the value as the next word', () => {
        expect(pick(tunnelsInCommand('ssh -L 8080:10.0.0.5:80 -R 9001:127.0.0.1:22 -D 1080 op@192.0.2.10', shell))).toEqual([
          { tool: 'ssh', kind: 'local', listen: '8080', target: '10.0.0.5:80', via: 'op@192.0.2.10', background: false },
          { tool: 'ssh', kind: 'remote', listen: '9001', target: '127.0.0.1:22', via: 'op@192.0.2.10', background: false },
          { tool: 'ssh', kind: 'dynamic', listen: '1080', target: null, via: 'op@192.0.2.10', background: false }
        ])
      })

      it('reads grouped and attached flags, and -f as background', () => {
        expect(pick(tunnelsInCommand('ssh -fNL 127.0.0.1:8443:10.0.0.7:443 jump', shell))).toEqual([
          { tool: 'ssh', kind: 'local', listen: '127.0.0.1:8443', target: '10.0.0.7:443', via: 'jump', background: true }
        ])
        expect(tunnelsInCommand('ssh -NL8080:10.0.0.5:80 jump', shell)[0]).toMatchObject({ spec: '-L 8080:10.0.0.5:80', background: false })
        expect(tunnelsInCommand('ssh -D1080 -N jump', shell)[0]).toMatchObject({ kind: 'dynamic', listen: '1080' })
      })

      it('reads -o forwards and ForkAfterAuthentication', () => {
        expect(pick(tunnelsInCommand('ssh -o LocalForward="8080 10.0.0.5:80" -oDynamicForward=1080 -o ForkAfterAuthentication=yes jump', shell))).toEqual([
          { tool: 'ssh', kind: 'local', listen: '8080', target: '10.0.0.5:80', via: 'jump', background: true },
          { tool: 'ssh', kind: 'dynamic', listen: '1080', target: null, via: 'jump', background: true }
        ])
        expect(tunnelsInCommand('ssh -o RemoteForward=9001 jump', shell)[0]).toMatchObject({ kind: 'remote-dynamic', listen: '9001' })
      })

      it('reads options after the destination, not words of the remote command', () => {
        expect(pick(tunnelsInCommand('ssh jump -N -R 2222:127.0.0.1:22', shell))).toEqual([
          { tool: 'ssh', kind: 'remote', listen: '2222', target: '127.0.0.1:22', via: 'jump', background: false }
        ])
        expect(tunnelsInCommand('ssh jump echo -L 1:2:3', shell)).toEqual([])
      })

      it('keeps a bracketed IPv6 address and a socket path whole', () => {
        expect(tunnelsInCommand("ssh -L '[::1]:8080:[2001:db8::5]:80' jump", shell)[0]).toMatchObject({ listen: '[::1]:8080', target: '[2001:db8::5]:80' })
        expect(tunnelsInCommand('ssh -L 5432:/run/postgresql/.s.PGSQL.5432 jump', shell)[0]).toMatchObject({ listen: '5432', target: '/run/postgresql/.s.PGSQL.5432' })
      })

      it('claims nothing for ssh with no forward, a control request, or an unknown option', () => {
        expect(tunnelsInCommand('ssh op@192.0.2.10', shell)).toEqual([])
        expect(tunnelsInCommand('ssh -O forward -L 8080:10.0.0.5:80 jump', shell)).toEqual([])
        expect(tunnelsInCommand('ssh -Z -L 8080:10.0.0.5:80 jump', shell)).toEqual([])
        expect(tunnelsInCommand('ssh -L 8080 jump', shell)).toEqual([])
        expect(tunnelsInCommand('ssh -L 8080:10.0.0.5:80', shell)).toEqual([])
      })

      it('reads a program path', () => {
        const program = shell === 'powershell' ? 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' : '/usr/bin/ssh'
        expect(tunnelsInCommand(`${program} -N -L 8080:10.0.0.5:80 jump`, shell)).toHaveLength(1)
      })
    })
  }
})

describe('claims nothing for a line it cannot read literally', () => {
  it('POSIX: variables, substitutions, ~ and unknown wrappers', () => {
    for (const line of [
      'ssh -L $PORT:10.0.0.5:80 jump',
      'ssh -L 8080:10.0.0.5:80 "$HOST"',
      'ssh -L 8080:10.0.0.5:80 $(cat host)',
      'ssh -L 8080:10.0.0.5:80 `cat host`',
      'ssh -L 8080:10.0.0.5:80 jump; echo $(date)',
      'ssh -F ~/.ssh/cfg -L 8080:10.0.0.5:80 jump',
      'sudo --mystery ssh -L 8080:10.0.0.5:80 jump',
      'ssh -L [::1]:8080:10.0.0.5:80 jump',
      'ssh -L 8080:10.0.0.5:80 j*'
    ]) expect(tunnelsInCommand(line, 'bash'), line).toEqual([])
  })

  it('PowerShell: variables, subexpressions, the & background operator and --%', () => {
    for (const line of [
      'ssh -L $port:10.0.0.5:80 jump',
      'ssh -L 8080:10.0.0.5:80 "$env:JUMP"',
      'ssh -L 8080:10.0.0.5:80 $(Get-Jump)',
      'ssh -N -L 8080:10.0.0.5:80 jump &',
      'ssh --% -L 8080:10.0.0.5:80 jump'
    ]) expect(tunnelsInCommand(line, 'powershell'), line).toEqual([])
  })

  it('reads a POSIX trailing & as background, and the same line is refused in PowerShell', () => {
    expect(tunnelsInCommand('nohup ssh -N -L 8080:10.0.0.5:80 jump &', 'zsh')[0]).toMatchObject({ background: true })
    expect(tunnelsInCommand('ssh -N -L 8080:10.0.0.5:80 jump & sleep 1', 'zsh')[0]).toMatchObject({ background: true })
    expect(tunnelsInCommand('ssh -N -L 8080:10.0.0.5:80 jump && echo up', 'zsh')[0]).toMatchObject({ background: false })
    expect(tunnelsInCommand('nohup ssh -N -L 8080:10.0.0.5:80 jump &', 'powershell')).toEqual([])
  })

  it('reads PowerShell quoting and the call operator', () => {
    expect(tunnelsInCommand("& 'C:\\Tools\\ssh.exe' -N -L '8080:10.0.0.5:80' jump", 'pwsh')[0]).toMatchObject({ listen: '8080', target: '10.0.0.5:80' })
  })

  it('reads nothing from an empty or non-string command', () => {
    expect(tunnelsInCommand('', 'zsh')).toEqual([])
    expect(tunnelsInCommand(undefined, 'zsh')).toEqual([])
  })
})

describe('chisel', () => {
  for (const shell of SHELLS) {
    it(`reads client remotes and server options (${shell})`, () => {
      expect(pick(tunnelsInCommand('chisel client --auth u:p 192.0.2.10:8000 R:socks 3000:10.0.0.5:80 R:2222:127.0.0.1:22 socks', shell))).toEqual([
        { tool: 'chisel', kind: 'remote-dynamic', listen: null, target: null, via: '192.0.2.10:8000', background: false },
        { tool: 'chisel', kind: 'local', listen: '3000', target: '10.0.0.5:80', via: '192.0.2.10:8000', background: false },
        { tool: 'chisel', kind: 'remote', listen: '2222', target: '127.0.0.1:22', via: '192.0.2.10:8000', background: false },
        { tool: 'chisel', kind: 'dynamic', listen: null, target: null, via: '192.0.2.10:8000', background: false }
      ])
      expect(pick(tunnelsInCommand('chisel server --reverse -p 8000 --host 0.0.0.0', shell))).toEqual([
        { tool: 'chisel', kind: 'server', listen: '0.0.0.0:8000', target: null, via: null, background: false }
      ])
      expect(tunnelsInCommand('chisel server --reverse', shell)[0]).toMatchObject({ listen: null })
    })

    it(`leaves a side chisel fills in by default unwritten (${shell})`, () => {
      expect(tunnelsInCommand('chisel client 192.0.2.10:8000 3000', shell)[0]).toMatchObject({ listen: null, target: null, spec: '3000' })
      expect(tunnelsInCommand('chisel client 192.0.2.10:8000 10.0.0.5:80', shell)[0]).toMatchObject({ listen: null, target: '10.0.0.5:80' })
    })

    it(`refuses an unknown flag, stdio, and a client with no remote (${shell})`, () => {
      expect(tunnelsInCommand('chisel client --mystery 192.0.2.10:8000 socks', shell)).toEqual([])
      expect(tunnelsInCommand('chisel client 192.0.2.10:8000 stdio:10.0.0.5:22', shell)).toEqual([])
      expect(tunnelsInCommand('chisel client 192.0.2.10:8000', shell)).toEqual([])
      expect(tunnelsInCommand('chisel --version', shell)).toEqual([])
    })
  }
})

describe('ligolo-ng', () => {
  for (const shell of SHELLS) {
    it(`reads agent and proxy (${shell})`, () => {
      expect(pick(tunnelsInCommand('./agent -connect 192.0.2.10:11601 -ignore-cert', shell))).toEqual([
        { tool: 'ligolo-ng', kind: 'agent', listen: null, target: null, via: '192.0.2.10:11601', background: false }
      ])
      expect(pick(tunnelsInCommand('ligolo-proxy -selfcert -laddr 0.0.0.0:11601', shell))).toEqual([
        { tool: 'ligolo-ng', kind: 'proxy', listen: '0.0.0.0:11601', target: null, via: null, background: false }
      ])
      expect(tunnelsInCommand('ligolo-proxy', shell)).toHaveLength(1)
      expect(tunnelsInCommand('agent.exe -bind 0.0.0.0:4444', shell)[0]).toMatchObject({ kind: 'agent', listen: '0.0.0.0:4444' })
    })

    it(`does not take any program called agent or proxy for ligolo-ng (${shell})`, () => {
      expect(tunnelsInCommand('agent --status', shell)).toEqual([])
      expect(tunnelsInCommand('agent', shell)).toEqual([])
      expect(tunnelsInCommand('proxy', shell)).toEqual([])
      expect(tunnelsInCommand('proxy -v', shell)).toEqual([])
      expect(tunnelsInCommand('ligolo-agent -version', shell)).toEqual([])
    })

    it(`reads ligolo and ligolo-ng as the agent, with its own -connect or -bind (${shell})`, () => {
      expect(pick(tunnelsInCommand('ligolo -connect 10.9.9.9:11601', shell))).toEqual([
        { tool: 'ligolo-ng', kind: 'agent', listen: null, target: null, via: '10.9.9.9:11601', background: false }
      ])
      const program = shell === 'powershell' ? 'C:\\Tools\\ligolo-ng.exe' : './ligolo-ng'
      expect(pick(tunnelsInCommand(`${program} -connect 192.0.2.10:11601 -ignore-cert`, shell))).toEqual([
        { tool: 'ligolo-ng', kind: 'agent', listen: null, target: null, via: '192.0.2.10:11601', background: false }
      ])
      expect(tunnelsInCommand('ligolo-ng -bind 0.0.0.0:4444', shell)[0]).toMatchObject({ kind: 'agent', listen: '0.0.0.0:4444', via: null })
    })

    it(`claims nothing for ligolo or ligolo-ng without -connect or -bind, or with an option it does not know (${shell})`, () => {
      for (const line of [
        'ligolo', 'ligolo-ng', 'ligolo -version', 'ligolo-ng -selfcert', 'ligolo -connect',
        'ligolo -mystery -connect 10.9.9.9:11601', 'ligolo -connect 10.9.9.9:11601 extra',
        // The line is refused whole: the ssh forward beside it is not claimed either.
        'ligolo-ng -selfcert ; ssh -N -L 8080:10.0.0.5:80 jump'
      ]) expect(tunnelsInCommand(line, shell), line).toEqual([])
    })
  }

  it('reads a ligolo line by its recorded shell', () => {
    expect(tunnelsInCommand('ligolo -connect $HOST:11601', 'zsh')).toEqual([])
    expect(tunnelsInCommand('ligolo -connect $HOST:11601', 'powershell')).toEqual([])
    expect(tunnelsInCommand("ligolo -connect '10.9.9.9:11601'", 'powershell')[0]).toMatchObject({ via: '10.9.9.9:11601' })
    // A POSIX `&` backgrounds it; PowerShell's `&` is refused.
    expect(tunnelsInCommand('ligolo -connect 10.9.9.9:11601 &', 'bash')[0]).toMatchObject({ via: '10.9.9.9:11601', background: true })
    expect(tunnelsInCommand('ligolo -connect 10.9.9.9:11601 &', 'powershell')).toEqual([])
  })
})

describe('socat', () => {
  for (const shell of SHELLS) {
    it(`reads a TCP listener and its target, and a connect-connect relay (${shell})`, () => {
      expect(pick(tunnelsInCommand('socat -d -d TCP-LISTEN:8080 TCP:10.0.0.5:80', shell))).toEqual([
        { tool: 'socat', kind: 'listen', listen: 'TCP-LISTEN:8080', target: 'TCP:10.0.0.5:80', via: null, background: false }
      ])
      // A comma is PowerShell's array operator: what socat would receive is not plain from the text.
      const options = tunnelsInCommand('socat TCP-LISTEN:8080,fork,reuseaddr TCP:10.0.0.5:80', shell)
      if (shell === 'powershell') expect(options).toEqual([])
      else expect(options[0]).toMatchObject({ listen: 'TCP-LISTEN:8080,fork,reuseaddr' })
      expect(tunnelsInCommand('socat tcp4:10.0.0.5:22 TCP4-L:2222', shell)[0]).toMatchObject({ kind: 'listen', listen: 'TCP4-L:2222', target: 'tcp4:10.0.0.5:22' })
      expect(tunnelsInCommand('socat TCP:192.0.2.10:9000 TCP:127.0.0.1:22', shell)[0]).toMatchObject({ kind: 'relay', listen: null, target: null })
    })

    it(`claims nothing for socat that is not TCP to TCP (${shell})`, () => {
      expect(tunnelsInCommand('socat TCP-LISTEN:4444 EXEC:/bin/sh', shell)).toEqual([])
      expect(tunnelsInCommand('socat - TCP:10.0.0.5:80', shell)).toEqual([])
      expect(tunnelsInCommand('socat --mystery TCP-LISTEN:1 TCP:10.0.0.5:80', shell)).toEqual([])
    })
  }
})

describe('sshuttle', () => {
  for (const shell of SHELLS) {
    it(`reads the remote and subnets, and -D as background (${shell})`, () => {
      expect(pick(tunnelsInCommand('sshuttle --dns -r op@192.0.2.10 10.0.0.0/24 10.0.1.0/24', shell))).toEqual([
        { tool: 'sshuttle', kind: 'routes', listen: null, target: '10.0.0.0/24 10.0.1.0/24', via: 'op@192.0.2.10', background: false }
      ])
      expect(tunnelsInCommand('sshuttle -D -r jump 0/0', shell)[0]).toMatchObject({ background: true })
      expect(tunnelsInCommand('sshuttle --remote=jump 0/0', shell)[0]).toMatchObject({ via: 'jump' })
      expect(tunnelsInCommand('sshuttle 10.0.0.0/24', shell)).toEqual([])
      expect(tunnelsInCommand('sshuttle --mystery -r jump 0/0', shell)).toEqual([])
    })
  }
})

describe('a line with more than one command', () => {
  it('reads every tunnel in it, and nothing when one part is a tunnel tool it cannot read', () => {
    expect(tunnelsInCommand('ssh -fNL 8080:10.0.0.5:80 jump && chisel client 192.0.2.10:8000 socks', 'zsh').map((f) => f.tool)).toEqual(['ssh', 'chisel'])
    expect(tunnelsInCommand('ssh -fNL 8080:10.0.0.5:80 jump; chisel client --mystery 192.0.2.10:8000 socks', 'zsh')).toEqual([])
    expect(tunnelsInCommand('echo hi; ls -la', 'zsh')).toEqual([])
  })
})

describe('TUNNEL_PROGRAM_WORDS', () => {
  // The HUD's database read keeps only command lines containing one of these
  // words (src/main/active-pivots.ts): a program this reader knows that
  // contains none of them would never reach it.
  it('is contained in every program name the reader recognises', () => {
    const lines = [
      'ssh -L 8080:10.0.0.5:80 u@h', '/usr/bin/ssh -D 1080 u@h', 'chisel server -p 8000', 'socat TCP-LISTEN:80 TCP:10.0.0.5:80',
      'sshuttle -r u@h 10.0.0.0/24', 'agent -connect 10.0.0.1:11601', 'ligolo-agent -connect 10.0.0.1:11601',
      'ligolo-ng_agent -connect 10.0.0.1:11601', 'proxy -selfcert', 'ligolo-ng-proxy -selfcert', 'ligolo_proxy -selfcert',
      'ligolo -connect 10.0.0.1:11601', 'ligolo-ng -connect 10.0.0.1:11601'
    ]
    for (const line of lines) {
      expect(tunnelsInCommand(line, 'zsh').length, line).toBeGreaterThan(0)
      expect(TUNNEL_PROGRAM_WORDS.some((w) => line.split(' ')[0].toLowerCase().includes(w)), line).toBe(true)
    }
    expect(tunnelsInCommand('C:\\Tools\\CHISEL.EXE server -p 8000', 'pwsh').length).toBeGreaterThan(0)
  })
})
