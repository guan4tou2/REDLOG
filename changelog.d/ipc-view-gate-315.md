- **Every IPC channel now goes through one gate.** `src/main/ipc/gate.ts` is
  the only place that holds Electron's `ipcMain`, and every channel is
  classified `allow` or `deny` for a read-only bundle view. No bundle view
  exists yet, so every channel works as before. A channel that is not
  classified stops the app at startup, and the unit suite catches it first.
  (#315)
