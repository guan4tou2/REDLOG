# Claude Code subagent fixture

Synthetic. Nothing here was copied from a real transcript. The files copy the
**shape** of Claude Code 2.1 transcripts on macOS: which fields exist, which
line they sit on, and how the files are laid out. Every value is made up.

- `<session>.jsonl` is a main session. Its Agent `tool_use` (`toolu_spawn_1`)
  gets a tool result line whose `toolUseResult` has `status: async_launched`
  and `agentId`.
- `<session>/subagents/agent-<agentId>.jsonl` is the subagent. Every line has
  `isSidechain: true`, `agentId` and the parent's `sessionId`. The first line
  has `parentUuid: null`. No line names the spawning tool call.
- `agent-<agentId>.meta.json` beside it holds `toolUseId`, the spawning
  `tool_use` id, with `agentType`, `description` and `spawnDepth`. Real meta
  files have more keys; only these are used.
- `legacy-session.jsonl` has no subagent fields. Its digests in
  `test/claude-subagent-capture.test.ts` were taken on `origin/main` before the
  subagent fields were added, so the test fails if such a transcript is stored
  differently.

Do not regenerate `legacy-session.jsonl`: changing it invalidates the digests.
