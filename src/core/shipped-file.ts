// Where a file that ships beside the code is read from. A function of the
// code's own directory only, so the layouts can be tested without moving the
// module.

import fs from 'fs'
import path from 'path'

/** The one place `relative` is looked for, for code located at `dirname`.
 *
 *  - Packaged: the code runs from <resources>/app.asar/out/main and
 *    electron-builder's `extraResources` puts the file under <resources>
 *    (app.asar holds only out/ and resources/).
 *  - A checkout: src/core (a source run) and out/main (electron-vite, the
 *    built app and its workers) are both two levels below it. Code that two
 *    worker entries share is emitted to out/main/chunks, one level further
 *    down, and is read as out/main.
 *
 *  Never a directory above the checkout, and never the working directory:
 *  either can hold some other copy. */
export function shippedFile(dirname: string, relative: string): string {
  if (path.basename(dirname) === 'chunks' && path.basename(path.dirname(dirname)) === 'main') dirname = path.dirname(dirname)
  const asar = dirname.search(/[\\/]app\.asar(?=[\\/]|$)/)
  if (asar >= 0) return path.join(dirname.slice(0, asar), relative)
  return path.join(dirname, '..', '..', relative)
}

/** The command-line client that ships with this build, or null when the build
 *  has none: Settings then draws nothing rather than a path that leads
 *  nowhere. */
export function findCli(dirname: string): string | null {
  const cli = shippedFile(dirname, path.join('cli', 'redlog-cli.js'))
  return fs.existsSync(cli) ? cli : null
}
