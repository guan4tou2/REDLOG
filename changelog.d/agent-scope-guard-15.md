- **An opt-in scope guard for Claude Code (#15).** It is off by default, and
  RedLog still only observes and warns on the HUD. Turned on in Settings > AI
  integrations > Claude Code, Claude Code asks RedLog before each Bash or
  WebFetch call. RedLog blocks a call whose target the project's scope does
  not hold, tells the agent why, and records a `system:agent_call_blocked`
  row. The guard reads the target and judges it with the same code as the
  existing scope warning. When RedLog cannot answer within 4 seconds, the
  call runs, unless the operator also ticks "Also block when RedLog cannot
  check"; then the call is blocked, including when the guard script itself
  cannot run. macOS and Linux only.
