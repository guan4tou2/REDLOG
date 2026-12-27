// C3.2(a) PR B1: the bundle import process for tests. The app starts the same
// entry as an Electron utility process (src/main/index.ts); under Vitest there
// is no Electron, so it runs as a Node child with the same heap cap, the same
// environment and the same protocol.

import { fork } from 'node:child_process'
import { importProcessEnv } from '../../src/main/services/bundle-import-protocol'
import type { SpawnImportProcess } from '../../src/main/services/bundle-import-service'

export const forkImportProcess: SpawnImportProcess = (file, heapMb) => {
  const child = fork(file, [], { execArgv: [`--max-old-space-size=${heapMb}`], env: importProcessEnv(), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  return {
    send: (job) => { child.send(job) },
    onMessage: (fn) => { child.on('message', fn) },
    onExit: (fn) => { child.once('exit', () => fn()) },
    kill: () => { child.kill('SIGKILL') }
  }
}
