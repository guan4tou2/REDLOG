- **`redlog-cli` can look up recorded evidence.** New read-only subcommands
  `query`, `target`, `http` and `loot` (with no text), plus `body` to read a
  stored body in parts. Each prints one line per row, cuts long values with the
  command that reads the rest, and ends with `end:` or the exact command for the
  next page; `--json` prints one object. Everything is masked by the project's
  delivery policy. `GET /api/events` now pages with `cursor`, and
  `GET /api/http/flows` is new. `loot <text>` still scans; `loot scan <text>`
  says so explicitly.
