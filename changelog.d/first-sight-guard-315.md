- **RedLog stops at startup if its IPC safety check cannot see new windows.**
  When the app is ready, before it opens a window, it checks that the IPC
  gate's first look at each window still runs first. If not, a development
  or CI build exits, and an installed build shows a short error and quits.
  The IPC gate also reports any window it did not see being created. (#315)
