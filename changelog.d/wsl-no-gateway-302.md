- **WSL shells no longer try the Windows gateway.** RedLog's API listens on
  127.0.0.1 only and refuses any other host name, so the bash and zsh hooks'
  fallback to the WSL2 default gateway could never reach it. When RedLog was
  not answering, a WSL shell spent up to two more `curl` timeouts on it once per
  shell. The hooks now send to 127.0.0.1 only, whatever an inherited
  `_REDLOG_HOST` says. Under WSL that needs mirrored networking or a forward to
  127.0.0.1. `wsl-redlog-test.sh` no longer reports the gateway as reachable.
  (#302)
