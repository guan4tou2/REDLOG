- **The hook spool reads regular files only.** A symbolic link, FIFO, device
  or directory in `~/.redlog/pending` is no longer opened. It is moved, as it
  is, into `pending/quarantine/_unknown/` and counted as malformed. Before, a
  link was followed to the file it named, and the parse error quoted the first
  ten characters of that file in the quarantine note. A FIFO stopped the app
  until something wrote to it. This matters once something other than this
  machine's shells writes into the spool, such as a container. (#176)
