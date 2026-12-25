- **Burp and Caido scopes are previewed, and only exact rules come across.**
  The create-project card and the Targets page read a Burp project options
  file or a Caido scope, list what would be added, what would be excluded and
  every rule left out with its reason, and write nothing until the import is
  confirmed. A rule limited to a protocol, port or path, a regex that is not a
  single host, a Burp simple-mode URL prefix, and a subdomains-only rule without
  its bare domain are no longer widened to a host rule. The import merges into
  the current scope and saves the same way an edit does. (#176)
