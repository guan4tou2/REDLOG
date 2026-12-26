- **Rotate the API token of a project backed up or restored with an earlier
  dev or rc build.** Those builds copied the project's API token into the
  backup, and a restore could bring it back. Settings, About, *Local API and
  command-line tool*, Rotate token replaces it.
- **A project whose token file cannot be read or written no longer shares the
  previous project's token.** When `api-token` in the project folder was a
  directory, or the folder was read-only, the open kept the token of the
  project opened before it and registered it for this one as well, so one
  token opened both. Such a project now gets a new token for the session,
  kept in memory and in `~/.redlog/api-token`; the next open tries the file
  again.
- **`~/.redlog/api-token` is owner-only every time it is written** (macOS,
  Linux). It was rewritten in place, and the 0600 mode applied only when the
  file was created, so a file that started 0644 stayed 0644. It is now
  replaced whole (a hook reads the old token or the new one, never part of
  one), 0600. On Windows it is still rewritten in place, and its ACL is
  narrowed to the owner the first time each run of RedLog writes it.
