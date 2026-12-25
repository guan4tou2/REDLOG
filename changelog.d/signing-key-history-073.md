- **A project restored on another computer keeps signing (Spec 073 FR-039).**
  An operator's signing key can now change over one chain while the operator id
  stays the same. Each key is kept with the period it was valid, and every row
  is checked against the key valid when it was written, by the Evidence page,
  the app's bundle check and `tools/redlog-verify.py`. A restore on a computer
  without the operator's key (or with a different one) now adds this computer's
  key instead of refusing. A bundle lists `signerKeys` in `operators.json` only
  for an operator with more than one key; bundles from before verify as they
  did.
