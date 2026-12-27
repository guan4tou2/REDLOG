- **A built-in terminal command keeps the last of its output.** A command's
  replay range is closed when its end reaches RedLog. The shell sends the end
  once its output is written to the terminal, before RedLog has always read
  all of it, so the last part of a large output could fall outside the range.
  RedLog now reads the terminal until it has gone quiet (at most half a second)
  before it closes the range. (#25)
