- **Web pages can no longer reach RedLog's local API.** The API on
  127.0.0.1 refuses any request a browser marks as coming from a page,
  including pages on other local ports, and answers no CORS preflight. Shell
  hooks, the CLI, the relay and plugins are unaffected.
