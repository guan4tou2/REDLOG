- **The chain records which scope was in force.** Each time the effective scope
  changes, a `system.config_changed` row carries it whole as
  `scope.effective`: on the save that changed it, or, when the scope on disk is
  not the last one on the chain at a project open, a save or an export plan, on
  a row of its own marked `observed`. The first open of an existing project
  writes one such row. (Spec 077 T101)
