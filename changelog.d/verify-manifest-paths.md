- **The offline verifier now treats manifest paths outside the bundle as
  missing.** `redlog-verify.py` reports a manifest file entry whose path is
  absolute, has a drive letter, is a network path, contains `..`, or resolves
  outside the bundle folder as a missing file. Bundles that RedLog writes are
  unaffected: all their paths are inside the bundle.
