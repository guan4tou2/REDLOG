- **Restore and the Windows uninstaller remove the Claude Code cause bridge's
  hooks.** **Settings ▸ Commands & terminal ▸ Changes on this machine** now lists
  the bridge when it is on, and **Restore** takes its hooks out of
  `~/.claude/settings.json`. Only the entries RedLog wrote go; your own hooks and
  other settings stay. A settings file that is not valid JSON is left as it was.
  The uninstaller's hook removal does the same. (#294)
