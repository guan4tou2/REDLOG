- **Opening a project no longer rereads every AI transcript.** RedLog
  reread the whole saved copy of each Claude Code and Codex transcript, and
  sometimes the transcript itself, each time a project opened. Now it reads
  only what is new. A transcript file replaced at the same path is now read
  from its start. Before, the read went on from the old position, and new
  turns were lost.
