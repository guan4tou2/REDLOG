- **Restore and the Windows uninstaller remove the Claude Code cause bridge's
  hooks.** **Settings ▸ Commands & terminal ▸ Changes on this machine** now lists
  the bridge when it is on, and its scripts in `~/.redlog/agent-cause`.
  **Restore** takes its hooks out of the settings file they were written to,
  even when RedLog now starts without the `CLAUDE_CONFIG_DIR` it had then. Only
  the entries RedLog wrote go; your own hooks and other settings stay. A
  settings file that is not valid JSON, or that RedLog cannot write, is left as
  it was, and the page says the bridge may still be on there, and why. A symlinked settings file stays a link, and an
  edit Claude Code makes while RedLog writes the file is kept. The uninstaller's
  hook removal does the same, and also removes `~/.redlog/agent-cause`, unless
  the bridge's hooks may still be on somewhere. (#294)
