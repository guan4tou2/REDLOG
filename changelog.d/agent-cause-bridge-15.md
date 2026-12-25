- **Claude Code commands can name the tool call that ran them.** Settings >
  AI integrations > Claude Code has a new option, off by default, that adds
  hooks to Claude Code's settings. With it on, a command that RedLog records
  from a Claude Code Bash tool call (`redlog-run`, a PTY-wrapped tool,
  `redlog-send.sh`) carries that call's `tool_use_id` as `agent_cause`. The
  hooks never block Claude Code, change its input or add to its context. Two
  Bash calls started at the same moment are not linked. macOS and Linux only.
  (#15)
