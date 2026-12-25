- **A forged row can no longer send a withheld command's recording out in a
  bundle.** When you mark a built-in terminal command "do not export" and it
  names only its recording, the export now finds that recording's cast from
  the session rows RedLog writes itself. A row sent through the API or the
  spool that pairs the recording with another cast is ignored. If RedLog's own
  rows name more than one cast for a recording, the export holds back all of
  them. (#328)
