- **The IPC gate's first look at each window now comes before any dependency
  loads.** The build keeps that check in its own file, which the app loads
  right after the SQLite setting and before every dependency. A test reads
  the built app to make sure. (#315)
