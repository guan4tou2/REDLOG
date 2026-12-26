- **A built-in terminal command's recorded output no longer misses its
  last line when the pane had been quiet.** RedLog now waits briefly after a
  command's end arrives, so it reads output the shell wrote just before
  sending the end. Before, a pane that had shown nothing for a moment was
  taken as caught up, and the command's byte range, its replay and the
  recording on disk at that moment could lack the output. (#25)
- On the fallback path, where the shell hook posts a command's end directly
  with curl because the outbox is unavailable, each prompt now returns about
  30–35 ms later, because the end waits at least 30 ms. (#25)
