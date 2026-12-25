- **A project restored on another computer keeps signing (Spec 073 FR-039).**
  An operator's signing key can now change over one chain while the operator id
  stays the same. A change is a chained `system:signing_key_added` row signed by
  the new key, and endorsed by the previous key when that key is on the same
  computer. The Evidence page, the app's bundle check and `tools/redlog-verify.py`
  follow those rows from the operator's first key; the key periods the database
  and `operators.json` (`signerKeys`) list must equal them, or the check fails.
  A change the previous key did not endorse is named with its time and the new
  key's fingerprint, and a bundle with one exits 6 (`keyChangeUnendorsed`)
  unless `--hash-only` is given. A restore on a computer without the operator's
  key (or with a different one, or back on a computer it was on before) no
  longer refuses: it shows the new key's fingerprint, and the project writes the
  change as its first row when it is next opened.
  Bundles from before verify as they did.
