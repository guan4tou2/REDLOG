- **A bundle with redacted rows can be re-exported.** A re-export now carries
  its source's export as it was sealed, logged rows included, and both
  verifiers check that part with the source's key. They print the source's
  signer, redaction policy and counts apart from the re-export's own. Such a
  re-export is bundle version 6; every other export is still version 5, and a
  verifier from before this stops at the version without checking anything.
  (#PRNUM)
