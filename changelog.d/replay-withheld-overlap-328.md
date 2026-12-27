- **Replay no longer hands out a withheld command's output through a
  neighbour.** `POST /api/terminal/replay` now checks what the slice it read
  actually covers, by the cast's own frame times. If a command you withheld
  ran inside that time, the replay is refused with 403. A withheld command
  that has not ended yet blocks every later slice of its recording. This
  applies to the byte-range read and to the time-window fallback. A command
  that only touches a slice's edges still replays. (#328)
