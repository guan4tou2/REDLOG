- **Burp and Caido scopes are previewed, and only exact rules come across.**
  The create-project card and the Targets page read a Burp project options
  file or a Caido scope, list what would be added, what would be excluded and
  every rule left out with its reason, and write nothing until the import is
  confirmed. A rule limited to a protocol, port or path, a regex that is not a
  single host, a Burp simple-mode URL prefix, and a subdomains-only rule without
  its bare domain are no longer widened to a host rule. The import merges into
  the current scope and saves the same way an edit does. (#176)

  **Behaviour change for an existing project:** a `scope.scopeFile` that
  points at a Burp file now takes only the exact rules too. Before, it took
  approximations (a host whose rule was limited to a protocol, port or path,
  or a regex read as a host), so the scope in force can be narrower than it
  was. Settings ▸ Scope lists each rule of the file that is not in force, with
  the reason, and the file's exclusion rules, which a scope file never applied.
