- **`~/.redlog` is owner-only, and the API token in it is replaced whole on
  Windows too.** On Windows RedLog narrows `%USERPROFILE%\.redlog` to the
  owner once per run, so files made in it inherit only the owner's entry, and
  `api-token` is now replaced through a temp file there instead of rewritten
  in place: a hook reads the old token or the new one, never part of one. A
  token file RedLog did not write itself (one moved in from elsewhere, which
  keeps its own ACL) is narrowed again on the next write. On macOS and Linux
  an existing `~/.redlog` that is wider than 0700 is set back to 0700.
- **A token left in a temp file is removed at start.** An app killed while it
  replaced `~/.redlog/api-token` could leave `.api-token.*.tmp` beside it,
  holding a token. The next start removes such files older than a minute.
