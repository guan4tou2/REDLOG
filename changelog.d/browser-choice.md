- **Choose which browser RedLog starts.** Browser settings list every
  installed Chrome, Chromium, Brave, Edge, Vivaldi, Arc and Firefox on macOS,
  Windows and Linux, and the choice is kept in the config. Chromium-family
  browsers start isolated, as before. Firefox starts on its own profile
  (`-no-remote -profile`) with the proxy written to its `user.js`, and trusts
  the capture certificate through an NSS `certutil` import into that profile
  only; without `certutil` it starts, and HTTPS pages warn. RedLog records
  Firefox's HTTP traffic, not its pages or console. Arc is listed as not
  supported.
