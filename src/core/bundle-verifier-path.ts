// Where the offline verifier that every evidence bundle carries is read from.
// A function of the code's own directory only, so the layouts can be tested
// without moving the module.

import fs from 'fs'
import path from 'path'
import { shippedFile } from './shipped-file'

const VERIFIER = path.join('tools', 'redlog-verify.py')

/** The places tried, in order, for code located at `dirname`. The packaged and
 *  checkout layouts are described at `shippedFile`.
 *
 *  Never a directory above the checkout, and never the working directory:
 *  either can hold some other verifier, and whatever is found here is shipped
 *  inside the evidence bundle as the one to check it with. */
function bundleVerifierCandidates(dirname: string): string[] {
  return [shippedFile(dirname, VERIFIER)]
}

/** The verifier to copy into a bundle. Throws, naming every place tried, when
 *  there is none: this bundle is sold as "with verifier", so a build that lost
 *  the file (it was once not packaged at all) must fail loudly rather than ship
 *  a bundle a recipient cannot check. */
export function findBundleVerifier(dirname: string): string {
  const candidates = bundleVerifierCandidates(dirname)
  const found = candidates.find((p) => fs.existsSync(p))
  if (!found) {
    throw new Error(`Evidence bundle verifier not found — this RedLog build is missing tools/redlog-verify.py. Tried: ${candidates.join(', ')}`)
  }
  return found
}
