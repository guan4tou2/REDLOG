- **bash on macOS spends less time per command.** The bash hook now reads the
  three command-class files again only when one of them may have changed: it
  is newer than a stamp the shell touches before each read, it appeared or
  went, or 30 seconds have gone by. bash 3.2, which macOS ships, read them one
  byte per system call. The prompt's DEBUG-trap repair sources a one-line file
  in `~/.redlog` instead of making a temporary file at every prompt. (#25)
