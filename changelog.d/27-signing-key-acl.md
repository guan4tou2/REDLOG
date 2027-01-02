- **A new signing key on Windows is readable by its owner only.** The file also
  carried a full-control entry for SYSTEM and a read entry for the logon
  session. Keys made before this keep the entries they have. (#27)
