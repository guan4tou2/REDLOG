- **bash prompts start fewer processes.** The bash hook read the shell's
  history through `$(history 1)` two or three times per command. Each read
  was a fork, and on macOS's bash 3.2 that was most of what even a stopped
  terminal paid per command. It now reads history through a private
  per-shell file in `~/.redlog`, emptied after each read. (#25)
