- **A Claude Code subagent's rows name where it came from.** Rows read from a
  `subagents/agent-<id>.jsonl` file now record the agent id, the session that
  started it, and, when Claude Code has written it, the tool call that started
  it. The tool result of that call records the agent id too. Rows captured
  before this, and rows of transcripts without subagents, are stored as before.
  (#15)
