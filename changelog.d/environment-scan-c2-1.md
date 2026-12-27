- **The first-run screen and Settings > Commands & terminal list what this
  machine already has.** The new "On this machine" list shows the shells with
  and without RedLog's hook, whether tmux is on PATH, whether something
  listens on 127.0.0.1:8080 (Burp Suite or Caido) and its process, and
  whether Claude Code's and Codex's session folders exist. Each row opens the
  existing flow that sets it up. The scan only reads: it installs and writes
  nothing, and the port check connects to 127.0.0.1 and sends no bytes. It
  runs when the list opens and on "Scan again", never on a timer. A row says
  "found" or "set up", never "verified". (C2.1)
