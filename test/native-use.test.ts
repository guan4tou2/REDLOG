// The recorder behind the two tracks (test/helpers/native-use.ts), on stand-in
// modules: a real spawn here would make this file a native-track file.
import { describe, expect, it } from 'vitest'
import { installNativeUseRecorder, type Recorder } from './helpers/native-use'

function fakes() {
  const calls: string[] = []
  const fn = (name: string) => (...args: unknown[]) => { calls.push(`${name}:${String(args[0])}`); return name }
  class Server { listen(...a: unknown[]) { calls.push(`listen:${JSON.stringify(a[0])}`); return this } }
  class Socket { connect(...a: unknown[]) { calls.push(`connect:${JSON.stringify(a[0])}`); return this } }
  class UdpSocket { bind() { calls.push('bind'); return this } send() { calls.push('send') } }
  const exec = fn('exec') as ((...a: unknown[]) => unknown) & { [k: symbol]: unknown }
  const custom = Symbol.for('nodejs.util.promisify.custom')
  exec[custom] = 'promisified'
  const childProcess = { spawn: fn('spawn'), spawnSync: fn('spawnSync'), exec, execSync: fn('execSync'), execFile: fn('execFile'), execFileSync: fn('execFileSync'), fork: fn('fork') }
  const fs = { watch: fn('watch') }
  const fsPromises = { watch: fn('pwatch') }
  let synced = 0
  const mods = { childProcess, net: { Server, Socket }, dgram: { Socket: UdpSocket }, fs, fsPromises, syncBuiltinESMExports: () => { synced++ } }
  return { mods: mods as unknown as Parameters<typeof installNativeUseRecorder>[0], fs, fsPromises, childProcess, Server, Socket, UdpSocket, calls, custom, synced: () => synced }
}

describe('native-use recorder', () => {
  it('records every spawner and still calls the real one', () => {
    const f = fakes()
    const r: Recorder = installNativeUseRecorder(f.mods, { uses: [], restore: [] })
    expect(f.synced()).toBe(1)
    for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const) {
      expect((f.childProcess[name] as (c: string) => string)('zsh')).toBe(name)
    }
    expect(r.uses.map((u) => u.detail)).toEqual(['spawn(zsh)', 'spawnSync(zsh)', 'exec(zsh)', 'execSync(zsh)', 'execFile(zsh)', 'execFileSync(zsh)', 'fork(zsh)'])
    expect(f.calls).toHaveLength(7)
    // util.promisify(exec) keeps working.
    expect((f.childProcess.exec as unknown as Record<symbol, unknown>)[f.custom]).toBe('promisified')
  })

  it('records sockets that listen, connect, bind or send', () => {
    const f = fakes()
    const r = installNativeUseRecorder(f.mods, { uses: [], restore: [] })
    new f.Server().listen(0, '127.0.0.1')
    new f.Server().listen({ path: '/tmp/x.sock' })
    new f.Socket().connect(8080, '127.0.0.1')
    new f.Socket().connect({ host: 'example.test', port: 443 })
    new f.UdpSocket().bind()
    new f.UdpSocket().send()
    expect(r.uses.map((u) => u.detail)).toEqual([
      'listen on port 0', 'listen on /tmp/x.sock', 'connect to 127.0.0.1:8080', 'connect to example.test:443', 'udp bind', 'udp send'
    ])
    expect(r.uses.every((u) => u.kind === 'socket')).toBe(true)
  })

  it('records an OS file watch', () => {
    const f = fakes()
    const r = installNativeUseRecorder(f.mods, { uses: [], restore: [] })
    expect(f.fs.watch('/tmp/dir')).toBe('watch')
    f.fsPromises.watch('/tmp/other')
    expect(r.uses).toMatchObject([
      { kind: 'file watch', detail: 'fs.watch(/tmp/dir)' },
      { kind: 'file watch', detail: 'fs.promises.watch(/tmp/other)' }
    ])
  })

  it('restores the originals', () => {
    const f = fakes()
    const spawn = f.childProcess.spawn
    const listen = f.Server.prototype.listen
    const r = installNativeUseRecorder(f.mods, { uses: [], restore: [] })
    expect(f.childProcess.spawn).not.toBe(spawn)
    for (const undo of r.restore) undo()
    expect(f.childProcess.spawn).toBe(spawn)
    expect(f.Server.prototype.listen).toBe(listen)
  })

  it('records nothing for a file that uses neither', () => {
    const r = installNativeUseRecorder(fakes().mods, { uses: [], restore: [] })
    expect(r.uses).toEqual([])
  })
})
