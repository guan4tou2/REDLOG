- **A backup no longer holds the project's API token.** A project that had
  been opened kept its token beside the database, and a backup copied it,
  while the backup's own list said no token was inside. It is now left out and
  listed as left out, and so is a copy made by "Recover into a copy…". A
  backup made before this still holds that file; restoring one no longer puts
  the token into the restored project, which gets a new one on its first open.
  The name is matched as macOS and Windows match it, without case and without
  trailing dots or spaces, so `API-TOKEN` is left out too; and the first open
  after a restore replaces any token file the folder holds instead of reading
  it. (Spec 073)
- **A restore on Windows waits for a scanner to let go.** When antivirus or
  the indexer held a file in the restored folder, the restore failed, left a
  `.restore-` folder behind, and with no other project the picker then could
  not list projects at all. The restore now waits up to three seconds, removes
  what it wrote when it gives up, and a leftover folder is neither listed nor
  in the way. A backup's folder and a recovered copy's get the same wait.
  (Spec 073)
- **The archive log no longer records an unarchive that did not happen.**
  When the archive marker could not be removed, the project stayed archived but
  `archive-log.jsonl` said it had been unarchived. A second line now says the
  action failed. (Spec 073)
