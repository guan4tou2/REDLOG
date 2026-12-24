- **The AI conversation reads as turns, by session.** Each user prompt and what
  followed it, thinking, tool calls with their output and the reply, fold
  together as one turn. A switch shows the conversation without thinking (the
  default), commands and their output only, or the full transcript, and each
  project remembers the choice. With more than one session, each session has a
  heading. A subagent's turns are grouped under the label Subagent, inside the
  session its rows name. The rows do not record which tool call started a
  subagent, so a subagent is not placed under a tool call. (#15)
