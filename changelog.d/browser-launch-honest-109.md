- **The capture browser launch says when nothing is recorded (#109).** RedLog
  now waits for the browser's first answer on its debugging pipe, for up to
  10 s. No answer: the browser stays open, a warning says RedLog is not
  recording it, and `browser_launched` says `cdpTransport: 'none'` with
  `cdpReason: 'no_answer'`. Chrome 158 and Edge 160 on Windows 11 gave no
  answer on their default profiles. A browser that hands the launch to one already open is
  reported as a failed launch and gets no `browser_launched`. An answered launch
  records the browser's product as `cdpProduct`. (#151)
