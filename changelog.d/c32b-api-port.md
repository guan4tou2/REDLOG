- **The local API's port is a setting (C3.2).** Settings, About, *Local API
  and command-line tool* shows the port the API listens on and moves it when
  Move is pressed. The port belongs to the machine, not to a project:
  it is kept in `~/.redlog/api-prefs.json`, and no project's config.yaml
  holds it. Only the number is kept. The API listens on 127.0.0.1 and nothing
  else, and an address in the file or from the window never reaches the bind.
- **A move binds the new port before it closes the old one.** `~/.redlog/api-port`
  names the new port once the API answers there. A port that is taken, below
  1024 or above 65535 is refused, and the API stays where it was. At start a
  taken port still gives a free one, as before, and the page says so.
- **What follows a move.** The shell hooks, the outbox sender, PowerShell, the
  CLI and the plugins read `api-port` for every event, so the next event goes
  to the new port. An event already on its way to the old one is spooled and
  replayed. `redlog-session` and the relay's background-output recorder read
  the port and the token once, at start; they now read both before every
  send, as the shell hooks do, so a process that binds the freed old port is
  never handed the token, and a session that runs across a move keeps
  recording. A 401 or no answer is followed by one more read.
- **`~/.redlog/api-port` is written atomically.** It is written beside itself
  and renamed over, and a link planted at that path is replaced, not followed.
