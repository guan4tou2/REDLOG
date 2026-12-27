import { afterEach, describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'

// Mirror the real API: /api/health is public, event delivery is authenticated.
async function startCollector(token: string) {
  const events: Array<{ data: Record<string, unknown> }> = []
  const server = createServer((req, res) => {
    if (req.url === '/api/health') { res.writeHead(200).end('{"ok":true}'); return }
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end(); return }
    if (req.url === '/api/whoami') { res.writeHead(200).end('{}'); return }
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => { events.push(JSON.parse(body)); res.writeHead(201).end() })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return { port, events, close: () => new Promise<void>(resolve => server.close(() => resolve())) }
}

const temporary: string[] = []
afterEach(() => { for (const p of temporary.splice(0)) fs.rmSync(p, { recursive: true, force: true }) })
const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`
const listen = requires('listen')
const suite = process.platform === 'win32' ? describe.skip : describe

suite('WSL shell directory selection', () => {
  for (const entry of ['common', 'sender'] as const) {
    // 'stale-token' is #326: with mirrored networking the native port answers,
    // because it is the Windows app, but it no longer accepts this token.
    // 'no-windows-path' is appendWindowsPath=false: cmd.exe is not on PATH and
    // only wslpath can say where it is.
    for (const variant of ['down', 'live', 'stale-token', 'no-windows-path'] as const) {
      const title = {
        down: 'does not let a stale native directory shadow the Windows app',
        live: 'keeps a live native app',
        'stale-token': 'does not adopt a live port that refuses the native token',
        'no-windows-path': 'finds cmd.exe when the Windows PATH is not appended'
      }[variant]
      listen.it(`${entry}: ${title}`, async () => {
        const native = await startCollector(variant === 'stale-token' ? 'rotated-token' : 'native-token')
        const windows = await startCollector('windows-token')
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-wsl-directory-'))
        temporary.push(root)
        const home = path.join(root, 'native-home'), winHome = path.join(root, 'windows-home'), bin = path.join(root, 'bin')
        const system32 = variant === 'no-windows-path' ? path.join(root, 'System32') : bin
        fs.mkdirSync(bin); fs.mkdirSync(system32, { recursive: true })
        for (const [dir, token, port] of [[home, 'native-token', variant === 'down' || variant === 'no-windows-path' ? 1 : native.port], [winHome, 'windows-token', windows.port]] as const) {
          fs.mkdirSync(path.join(dir, '.redlog'), { recursive: true })
          fs.writeFileSync(path.join(dir, '.redlog', 'api-token'), token)
          fs.writeFileSync(path.join(dir, '.redlog', 'api-port'), String(port))
        }
        fs.writeFileSync(path.join(system32, 'cmd.exe'), `#!/bin/sh\nprintf '%s\\n' ${quote(winHome)}\n`, { mode: 0o755 })
        fs.writeFileSync(path.join(bin, 'wslpath'), `#!/bin/sh\nif [ "$1" = -u ]; then printf '%s\\n' ${quote(path.join(system32, 'cmd.exe'))}; else printf '%s\\n' "$1"; fi\n`, { mode: 0o755 })
        // A real WSL PATH may carry /mnt/c/Windows; this variant must not.
        const basePath = variant === 'no-windows-path' ? '/usr/local/bin:/usr/bin:/bin' : process.env.PATH
        const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: `${bin}:${basePath}`, WSL_DISTRO_NAME: 'test-kali', REDLOG_SHELL: 'bash' }
        delete env._REDLOG_DIR; delete env._REDLOG_HOST; delete env.REDLOG_EXTERNAL_SESSION
        const common = path.resolve('hooks/shell-common.sh'), sender = path.resolve('hooks/redlog-send.sh')
        const script = entry === 'common'
          ? `source ${quote(common)}; _redlog_send_event command_start wsl-directory-probe`
          : `source ${quote(sender)} wsl-directory-probe command_start; wait`
        try {
          let output = ''; const result = await new Promise<number | null>((resolve, reject) => {
            const child = spawn('bash', ['--norc', '-c', script], { env, stdio: ['ignore', 'pipe', 'pipe'] })
            child.stdout.on('data', d => { output += d }); child.stderr.on('data', d => { output += d });
            const timer = setTimeout(() => { child.kill(); reject(new Error('directory probe exceeded 10s')) }, 10_000)
            child.on('error', reject); child.on('close', code => { clearTimeout(timer); resolve(code) })
          })
          expect(result).toBe(0)
          const expected = variant === 'live' ? native : windows
          expect(expected.events.map(e => e.data.command), `output=${output}, native=${JSON.stringify(native.events)}, windows=${JSON.stringify(windows.events)}`).toContain('wsl-directory-probe')
          expect((variant === 'live' ? windows : native).events).toHaveLength(0)
        } finally { await native.close(); await windows.close() }
      }, 15_000)
    }

    // #302: RedLog's API binds 127.0.0.1 and refuses any other Host (#284), so
    // the WSL2 gateway is never RedLog. With RedLog not answering, the hook
    // once asked `ip route` for the gateway and probed it, up to two more
    // curl timeouts per shell. It now asks 127.0.0.1 only, and no inherited
    // _REDLOG_HOST can point it, and the token it carries, elsewhere.
    it(`${entry}: under WSL, asks 127.0.0.1 only and never the gateway`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-wsl-gateway-'))
      temporary.push(root)
      const dir = path.join(root, '.redlog'), bin = path.join(root, 'bin'), log = path.join(root, 'calls.log')
      fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(bin)
      fs.writeFileSync(path.join(dir, 'api-token'), 'wsl-token')
      fs.writeFileSync(path.join(dir, 'api-port'), '1')
      fs.writeFileSync(path.join(dir, 'active-identity.json'), '{"engagementId":"eng-1","operatorId":"op-1"}')
      const realCurl = fs.existsSync('/usr/bin/curl') ? '/usr/bin/curl' : 'curl'
      fs.writeFileSync(path.join(bin, 'ip'), `#!/bin/sh\necho "ip $*" >> ${quote(log)}\necho 'default via 10.255.255.1 dev eth0'\n`, { mode: 0o755 })
      fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\nfor a in "$@"; do case "$a" in http://*) echo "curl $a" >> ${quote(log)};; esac; done\nexec ${realCurl} "$@"\n`, { mode: 0o755 })
      const script = entry === 'common'
        ? `source ${quote(path.resolve('hooks/shell-common.sh'))}; _redlog_send_event command_start wsl-gateway-probe; redlog status >/dev/null 2>&1; true`
        : `source ${quote(path.resolve('hooks/redlog-send.sh'))} wsl-gateway-probe command_start; wait`
      // Once with nothing inherited (the resolve runs), once with a host
      // inherited from an older hook or a direnv file.
      for (const inherited of [undefined, '10.255.255.1']) {
        const env: NodeJS.ProcessEnv = {
          ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, WSL_DISTRO_NAME: 'test-kali', REDLOG_SHELL: 'bash',
          _REDLOG_DIR: dir, REDLOG_SENDER: 'off'
        }
        delete env.REDLOG_EXTERNAL_SESSION; delete env._REDLOG_HOST
        if (inherited) env._REDLOG_HOST = inherited
        await new Promise<void>((resolve, reject) => {
          const child = spawn('bash', ['--norc', '-c', script], { env, stdio: ['ignore', 'ignore', 'ignore'] })
          const timer = setTimeout(() => { child.kill(); reject(new Error('gateway probe exceeded 10s')) }, 10_000)
          child.on('error', reject); child.on('close', () => { clearTimeout(timer); resolve() })
        })
      }
      const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []
      expect(calls.filter((c) => c.startsWith('ip ')), calls.join('\n')).toEqual([])
      expect(calls.filter((c) => c.startsWith('curl ') && !c.startsWith('curl http://127.0.0.1:')), calls.join('\n')).toEqual([])
    }, 15_000)

    // WSL interop hands the shell's stdin to cmd.exe. The common adapter asks
    // cmd.exe for %USERPROFILE% while the hook is being sourced, so a script
    // piped into an interactive shell lost every line to it, and the bash
    // step of the packaged smoke recorded nothing. The stub reads stdin dry,
    // as interop would.
    it(`${entry}: leaves the shell's own stdin to the shell`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-wsl-stdin-'))
      temporary.push(root)
      const home = path.join(root, 'native-home'), winHome = path.join(root, 'windows-home'), bin = path.join(root, 'bin')
      fs.mkdirSync(bin)
      fs.mkdirSync(path.join(winHome, '.redlog'), { recursive: true })
      fs.writeFileSync(path.join(winHome, '.redlog', 'api-token'), 'windows-token')
      fs.writeFileSync(path.join(winHome, '.redlog', 'api-port'), '1')
      fs.writeFileSync(path.join(bin, 'cmd.exe'), `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' ${quote(winHome)}\n`, { mode: 0o755 })
      fs.writeFileSync(path.join(bin, 'wslpath'), `#!/bin/sh\nprintf '%s\\n' "$1"\n`, { mode: 0o755 })
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, WSL_DISTRO_NAME: 'test-kali', REDLOG_SHELL: 'bash' }
      delete env._REDLOG_DIR; delete env._REDLOG_HOST; delete env.REDLOG_EXTERNAL_SESSION
      const script = entry === 'common'
        ? `source ${quote(path.resolve('hooks/shell-common.sh'))}; _redlog_resolve_dir; IFS= read -r line; echo "kept=$line"`
        : `source ${quote(path.resolve('hooks/redlog-send.sh'))} wsl-stdin-probe command_start; wait; IFS= read -r line; echo "kept=$line"`
      let output = ''
      await new Promise<void>((resolve, reject) => {
        const child = spawn('bash', ['--norc', '-c', script], { env, stdio: ['pipe', 'pipe', 'pipe'] })
        child.stdout.on('data', d => { output += d }); child.stderr.on('data', d => { output += d })
        const timer = setTimeout(() => { child.kill(); reject(new Error('stdin probe exceeded 10s')) }, 10_000)
        child.on('error', reject); child.on('close', () => { clearTimeout(timer); resolve() })
        child.stdin.end('echo wsl-canary\n')
      })
      expect(output).toContain('kept=echo wsl-canary')
    }, 15_000)
  }
})
