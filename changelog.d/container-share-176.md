- **A shell in a container can record its commands.** While a project is
  open, RedLog keeps a copy of its identity in `~/.redlog/container/`, a
  directory that holds nothing else. A container that mounts it read-only,
  with `~/.redlog/pending` mounted over its `pending`, keeps each command in
  the spool, and RedLog writes it to the project within 30 seconds. The
  container gets no token, and its output is not recorded.
  `docs/container-capture.md` has the commands for Docker and Exegol. (#176)
