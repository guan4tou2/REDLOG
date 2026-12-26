- **The IPC gate's self-check covers more of Electron.** The check now
  records each window's listeners when RedLog first sees it, and reports any
  listener added later on the events that carry page traffic. It also reports
  more listeners than expected on any other event, and any custom URL scheme
  other than RedLog's screenshot scheme. In a bundle view, RedLog drops any
  message that carries a message port, and runs the check again every 5
  seconds and whenever a window takes focus. (#315)
