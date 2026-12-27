- **The API token is replaced whole on Windows too.** `~/.redlog/api-token`
  is now written through a temp file in `~/.redlog/credentials`, which RedLog
  already makes owner-only and inheritable, and renamed into place: a hook
  reads the old token or the new one, never part of one, and the file keeps
  the owner-only entry without an icacls run per write. A token file RedLog did
  not write itself (one moved in from elsewhere, which keeps its own ACL), or
  one written while the credentials folder could not be prepared, is narrowed
  on its own. `~/.redlog` itself is left as it is on Windows: it holds the
  projects.
- **On macOS and Linux an existing `~/.redlog` wider than 0700 is set back to
  0700.**
- **A token left in a temp file is removed at start.** An app killed while it
  replaced `~/.redlog/api-token` could leave an `.api-token.<pid>.<time>.tmp`
  file in `~/.redlog` or `~/.redlog/credentials`, holding a token. The next
  start removes such files older than a minute.
