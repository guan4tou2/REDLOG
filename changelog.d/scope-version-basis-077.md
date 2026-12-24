- **A delivery names the scope version it was judged by.** The delivery record's
  `basis.scopeVersion` is now `{ id, scopeHash }`: the `system.config_changed`
  row whose scope was in force, and that scope's hash. An export plan, `GET
  /api/export/har` and `POST /api/export/bundle` fail with `scope-not-on-chain`
  rather than make a file from a scope the chain does not hold. API reads only
  look the version up and give `null` when the scope on disk has moved since
  the last version. Bundles and files made before this keep `scopeVersion:
  null` and verify as before. (Spec 077 T103, first part)
