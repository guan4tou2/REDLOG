- **A changed verifier inside a bundle is found.** Both verifiers now check
  `redlog-verify.py`, `verify.sh` and `verify.cmd` against the manifest. A
  changed one fails the bundle (exit 1) and is named; importing such a bundle,
  or re-exporting a view already imported from one, is refused. A copy without them still verifies, and `redlog-verify.py` says
  which are missing. The bundle format is unchanged. A changed verifier can
  print anything, so the bundle's README says to use one from the RedLog
  repository when in doubt. (#370)
- **Older bundles can be checked after a token rotation.** RedLog still keeps
  no old token or token hash. `docs/audit-trail.md` now says how to check a
  bundle's seal against the project's chain, which a rotation does not change.
  Bundles of version 3 or earlier have no seal and still need the old token.
  (#351)
