- **The offline verifier no longer follows links inside the bundle.**
  `redlog-verify.py` checks every part of a path the bundle supplies, and
  treats a symbolic link or, on Windows, a reparse point as a missing file.
  It still reports each link it finds as a bundle link. Bundles that RedLog
  writes contain no links.
