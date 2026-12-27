import fs from 'node:fs'
import path from 'node:path'

/** What the uninstaller's `--remove-hooks` run takes out of ~/.redlog besides
 *  the enrolments (#102).
 *
 *  The app leaves `api-port` and `active-identity.json` behind across restarts
 *  on purpose: a running RedLog rewrites them, and deleting them on close once
 *  broke the CLI (api-server.ts, stopApiServer). After an uninstall nothing
 *  rewrites them, and a shell that still has the hook loaded reads them as a
 *  RedLog that is running with a project open, and waits on it for every
 *  command. The per-process scratch files a hook left empty go too.
 *
 *  The Claude Code cause bridge's scripts in agent-cause/ go as well, once
 *  removeInstalledHooks has taken its entries out of Claude Code's settings
 *  (security review of #354), unless `keepCauseBridge` says a settings file
 *  may still hold its hooks.
 *
 *  Kept: the token (a reinstall picks it up), the spool, the shell copies and
 *  everything an operator wrote. Not run on an upgrade: installer.nsh skips
 *  `--remove-hooks` then. Returns the names removed. */
export function removeRuntimeStateOnUninstall(redlogDir: string, opts: { keepCauseBridge?: boolean } = {}): string[] {
  const removed: string[] = []
  let names: string[]
  try { names = fs.readdirSync(redlogDir) } catch { return removed }
  for (const name of names) {
    const scratch = /^\.(curl-auth|reply)\.\d+$/.test(name)
    if (name !== 'api-port' && name !== 'active-identity.json' && !scratch) continue
    const file = path.join(redlogDir, name)
    try {
      const st = fs.lstatSync(file)
      if (!st.isFile() || (scratch && st.size > 0)) continue
      fs.unlinkSync(file)
      removed.push(name)
    } catch { /* already gone, or not ours to remove */ }
  }
  // The container share's copy of the identity says the same thing to a
  // container's hook (active-identity.ts).
  const mirror = path.join('container', 'active-identity.json')
  try {
    if (fs.lstatSync(path.join(redlogDir, mirror)).isFile()) {
      fs.unlinkSync(path.join(redlogDir, mirror))
      removed.push(mirror)
    }
  } catch { /* not there */ }
  // Kept while the bridge's hooks may still be in a settings file RedLog could
  // not change: they go on running the script, which must stay there.
  if (opts.keepCauseBridge) return removed
  const cause = path.join(redlogDir, 'agent-cause')
  try {
    if (fs.lstatSync(cause).isDirectory()) {
      fs.rmSync(cause, { recursive: true, force: true })
      removed.push('agent-cause')
    }
  } catch { /* not there */ }
  return removed
}
