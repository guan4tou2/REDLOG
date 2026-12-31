- **Uninstalling on Windows waits for RedLog.exe to be free.** The uninstaller
  tried to delete it once, so a program still using the file at that moment
  could leave it behind. It now tries for up to 20 seconds.
