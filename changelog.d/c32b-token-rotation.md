- **The open project's API token can be rotated (C3.2).** Settings, About,
  *Local API and command-line tool*, Rotate token. The current operator token
  is refused from the next request on, and so is the project's token from
  before the FR-078 upgrade, if it has one: a rotation is for a token that may
  have leaked, and the older value is a copy of the same secret. There is no
  grace period. Source credentials (`rlc1.`) are not touched.
- **It asks first.** The dialog lists what happens: shells, the CLI and the
  plugins on this computer take the new token on their next event and keep
  recording; copies of the old token outside this computer, such as another
  host's hook or a saved curl command, stop recording, and what they send is
  refused and lost until they get the new token. A box has to be ticked
  before Rotate is enabled. Afterwards the page names the file that holds the
  new token, `~/.redlog/api-token` (`redlog-cli token` prints it), never the
  token itself.
- **What an open shell does.** It reads `~/.redlog/api-token` for every event,
  so the next command is recorded with the new token. An event sent with the
  old token at the moment of the rotation is refused, spooled with its project
  identity and replayed by RedLog, which needs no token for that.
  `redlog-session` and background output read the token before every send
  and once more after a refusal.
- **Bundles exported before a rotation** keep the `manifest.hmac` made with the
  token in force then; it checks with that token, not the new one.
