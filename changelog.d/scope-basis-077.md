- **Deliver by the scope at the time of each event.** `POST /api/export/bundle`
  (`{ "scope_basis": "at-event" }`), `GET /api/export/har?scope_basis=at-event`
  and `redlog-cli export bundle --scope-basis at-event` judge each row by the
  scope that was in force when it happened. A row that was out of scope then is
  withheld as out of scope. A row whose scope then cannot be told, including
  one recorded before the project's first scope version, is asked about. Every
  delivery record now says which basis it used (`basis.scopeBasis`); the
  default and the app's Export menu stay `current`. (Spec 077 T103)
